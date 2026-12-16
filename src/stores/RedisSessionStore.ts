/**
 * RedisSessionStore — Redis-backed session store implementation.
 *
 * Stores each session as a JSON string in Redis with automatic TTL
 * expiration. Suitable for multi-node deployments where session state
 * must be shared across processes.
 *
 * Key pattern: {prefix}:session:{sessionId}
 * Value: JSON-serialized SerializedSessionState
 *
 * Requires the `ioredis` package as an optional dependency.
 * If ioredis cannot be loaded, construction fails before serving requests.
 * File/memory-only installs do not load the optional library.
 *
 * Connection is lazy: the Redis client is not created until the first
 * store operation, avoiding startup failures when Redis is unreachable
 * but the store is not yet used.
 */

import type { SessionState } from "../SessionIsolation";
import {isDeepStrictEqual} from "node:util";
import {legacySessionUpgrade} from "../SessionStore";
import type { VersionedSessionStore, SessionVersion } from "../SessionStore";
import { serializeSessionState, deserializeSessionState, SessionStoreError, SessionStoreUnavailableError, validateSessionVersion, assertSerializedSessionState, isSessionStoreError } from "../SessionStore";

const DEFAULT_REDIS_URL = "redis://127.0.0.1:6379";
const DEFAULT_KEY_PREFIX = "evokore";
const DEFAULT_TTL_MS = 60 * 60 * 1000; // 1 hour
const MISSING_REDIS_DEPENDENCY_MESSAGE = "RedisSessionStore requires a loadable 'ioredis' package. Install or repair it with: npm install ioredis";

export interface RedisSessionStoreOptions {
  /** Redis connection URL. Defaults to EVOKORE_REDIS_URL or redis://127.0.0.1:6379 */
  url?: string;
  /** Redis key namespace prefix. Defaults to EVOKORE_REDIS_KEY_PREFIX or 'evokore' */
  keyPrefix?: string;
  /** Session TTL in milliseconds. Defaults to EVOKORE_SESSION_TTL_MS or 3600000 (1 hour) */
  ttlMs?: number;
}

/**
 * Minimal type for the ioredis client interface we consume.
 * This avoids requiring ioredis types at compile time since it is optional.
 */
interface RedisClient {
  eval(script: string, numberOfKeys: number, ...args: string[]): Promise<unknown>;
  connect(): Promise<void>;
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ...args: (string | number)[]): Promise<string | null>;
  del(...keys: string[]): Promise<number>;
  scan(cursor: string | number, ...args: (string | number)[]): Promise<[string, string[]]>;
  quit(): Promise<string>;
  status: string;
  disconnect(): void;
  on(event: "error", listener: (error: Error) => void): unknown;
}

const CREATE_SESSION_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) ~= 0 then return 0 end
redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
return 1
`;
const UPGRADE_LEGACY_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
if raw ~= ARGV[1] then return 0 end
local current = cjson.decode(raw)
if type(current) ~= 'table' then error('Invalid legacy session') end
if current.generation ~= nil or current.revision ~= nil then return 0 end
local ttl = redis.call('PTTL', KEYS[1])
if ttl == -2 then return 0 end
if ttl == -1 then ttl = tonumber(ARGV[3]) end
if ttl <= 0 then return 0 end
redis.call('SET', KEYS[1], ARGV[2], 'PX', ttl)
return 1
`;
const CHECK_SESSION_VERSION = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
if raw ~= ARGV[4] then return 0 end
local decoded, current = pcall(cjson.decode, raw)
if not decoded then return -1 end
if type(current) == 'table' and current.generation == nil and current.revision == nil then return 0 end
local expected = cjson.decode(ARGV[1])
if type(current) ~= 'table' or type(current.generation) ~= 'string' or current.generation == '' or
   type(current.revision) ~= 'number' or current.revision < 0 or current.revision > 9007199254740991 or current.revision % 1 ~= 0 or
   current.sessionId ~= expected.sessionId then return -1 end
local owner = current.tenantId
if owner == cjson.null then owner = nil end
if owner ~= nil and type(owner) ~= 'string' then return -1 end
local expectedOwner = expected.tenantId
if expectedOwner == cjson.null then expectedOwner = nil end
if current.generation ~= expected.generation or current.revision ~= expected.revision or owner ~= expectedOwner then return 0 end
`;
const UPDATE_SESSION_SCRIPT = CHECK_SESSION_VERSION + `
redis.call('SET', KEYS[1], ARGV[2], 'PX', ARGV[3])
return 1
`;
const DELETE_SESSION_SCRIPT = CHECK_SESSION_VERSION + `
redis.call('DEL', KEYS[1])
return 1
`;
const DELETE_SNAPSHOT_SCRIPT = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
redis.call('DEL', KEYS[1])
return 1
`;
const SET_SNAPSHOT_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
if ARGV[2] == '0' then
  if raw then return 0 end
elseif raw ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[3], 'PX', ARGV[4])
return 1
`;

export class RedisSessionStore implements VersionedSessionStore {
  private readSnapshots = new WeakMap<SessionState,string>();
  private url: string;
  private keyPrefix: string;
  private ttlMs: number;
  private client: RedisClient | null = null;
  private connectPromise: Promise<RedisClient> | null = null;
  private readonly Redis: new (url: string, options: object) => RedisClient;

  constructor(options?: RedisSessionStoreOptions) {
    try {
      const loaded: unknown = require("ioredis");
      const candidate = loaded && typeof loaded === "object" && "default" in loaded ? loaded.default : loaded;
      if (typeof candidate !== "function") throw new TypeError("Invalid Redis client export");
      // Verify constructability without opening a connection or invoking the export.
      Reflect.construct(Object, [], candidate);
      // The optional library's constructor signature is a runtime dependency contract.
      const constructor = candidate as unknown as new (url: string, options: object) => RedisClient;
      this.Redis = constructor;
    } catch (error) {
      throw new Error(MISSING_REDIS_DEPENDENCY_MESSAGE, { cause: error });
    }
    this.url = options?.url ?? DEFAULT_REDIS_URL;
    this.keyPrefix = options?.keyPrefix ?? DEFAULT_KEY_PREFIX;
    this.ttlMs = options?.ttlMs ?? DEFAULT_TTL_MS;
  }

  /**
   * Build the Redis key for a given session ID.
   */
  private key(sessionId: string): string {
    return `${this.keyPrefix}:session:${sessionId}`;
  }

  /**
   * Extract the session ID from a Redis key.
   */
  private sessionIdFromKey(key: string): string {
    const prefix = `${this.keyPrefix}:session:`;
    return key.slice(prefix.length);
  }

  /**
   * Lazily connect to Redis on first use.
   * Construction has already checked the optional library.
   */
  private async ensureClient(): Promise<RedisClient> {
    if (this.client && this.client.status === "ready") {
      return this.client;
    }

    if (this.connectPromise) {
      return this.connectPromise;
    }

    if (this.client) {
      this.client.disconnect();
      this.client = null;
    }
    this.connectPromise = (async () => {
      const client = new this.Redis(this.url, {
        maxRetriesPerRequest: 0,
        lazyConnect: true,
        enableOfflineQueue: false,
        connectTimeout: 5000,
        commandTimeout: 5000,
        retryStrategy: () => null,
      });

      // Requests report errors to their caller; avoid a background retry loop
      // that can outlive an unsuccessful connection attempt.
      client.on("error", () => {});
      try {
        await client.connect();
      } catch (error) {
        try { client.disconnect(); } catch { /* Preserve the original connection failure. */ }
        throw error;
      }
      this.client = client;
      return client;
    })();

    try {
      const client = await this.connectPromise;
      return client;
    } finally {
      this.connectPromise = null;
    }
  }

  private async conditional(script: string, sessionId: string, args: string[], operationName: string): Promise<boolean> {
    try {
      const client = await this.ensureClient();
      const result = await client.eval(script, 1, this.key(sessionId), ...args);
      if (result === -1) throw new SessionStoreError("corrupt", operationName);
      if (result !== 0 && result !== 1) throw new Error("Invalid conditional session result");
      // A losing CAS must not disguise a concurrently corrupted record as absence.
      if (result === 0) await this.readRecord(sessionId, operationName);
      return result === 1;
    } catch (error) {
      if (isSessionStoreError(error)) throw error;
      throw new SessionStoreUnavailableError(operationName, error);
    }
  }

  async createIfAbsent(sessionId: string, state: SessionState): Promise<boolean> {
    if (state.sessionId !== sessionId || state.revision !== 0) throw new Error("Invalid initial session version");
    validateSessionVersion({ generation: state.generation!, revision: state.revision, tenantId: state.tenantId });
    const serialized = serializeSessionState(state);
    assertSerializedSessionState(serialized);
    if (await this.readRecord(sessionId, "createIfAbsent")) return false;
    return this.conditional(CREATE_SESSION_SCRIPT, sessionId, [JSON.stringify(serialized), String(this.ttlMs)], "createIfAbsent");
  }

  async upgradeLegacyIfCurrent(sessionId: string, expected: SessionState, generation: string): Promise<boolean> {
    const upgraded = legacySessionUpgrade(sessionId, expected, generation);
    const canonical = JSON.stringify(serializeSessionState(expected));
    const raw = this.readSnapshots.get(expected) ?? canonical;
    if (!isDeepStrictEqual(JSON.parse(raw),JSON.parse(canonical))) return false;
    const current = await this.readRecord(sessionId, "upgradeLegacyIfCurrent");
    if (!current || current.raw !== raw) return false;
    return this.conditional(UPGRADE_LEGACY_SCRIPT, sessionId, [raw, JSON.stringify(serializeSessionState(upgraded)), String(this.ttlMs)], "upgradeLegacyIfCurrent");
  }

  async updateIfCurrent(sessionId: string, state: SessionState, expected: SessionVersion): Promise<boolean> {
    validateSessionVersion(expected, true);
    if (state.sessionId !== sessionId || state.generation !== expected.generation || state.revision !== expected.revision || state.tenantId !== expected.tenantId) return false;
    const record = await this.readRecord(sessionId, "updateIfCurrent");
    if (!record) return false;
    const serialized = serializeSessionState({ ...state, revision: expected.revision + 1 });
    assertSerializedSessionState(serialized);
    return this.conditional(UPDATE_SESSION_SCRIPT, sessionId, [JSON.stringify({ ...expected, sessionId }), JSON.stringify(serialized), String(this.ttlMs), record.raw], "updateIfCurrent");
  }

  async deleteIfCurrent(sessionId: string, expected: SessionVersion): Promise<boolean> {
    validateSessionVersion(expected);
    const record = await this.readRecord(sessionId, "deleteIfCurrent");
    if (!record) return false;
    return this.conditional(DELETE_SESSION_SCRIPT, sessionId, [JSON.stringify({ ...expected, sessionId }), "", "", record.raw], "deleteIfCurrent");
  }

  private async readRecord(sessionId: string, operation: string): Promise<{ raw: string; state: SessionState } | undefined> {
    try {
      const client = await this.ensureClient();
      const raw = await client.get(this.key(sessionId));
      if (raw === null) return undefined;
      try {
        const parsed: unknown = JSON.parse(raw);
        assertSerializedSessionState(parsed);
        if (parsed.sessionId !== sessionId) throw new TypeError("Invalid stored session identity");
        return { raw, state: deserializeSessionState(parsed) };
      } catch (error) {
        throw new SessionStoreError("corrupt", operation, error);
      }
    } catch (error) {
      if (isSessionStoreError(error)) throw error;
      throw new SessionStoreUnavailableError(operation, error);
    }
  }

  async get(sessionId: string, tenantId?: string): Promise<SessionState | undefined> {
    const record = await this.readRecord(sessionId, "get");
    if (!record || (tenantId !== undefined && record.state.tenantId !== tenantId)) return undefined;
    this.readSnapshots.set(record.state, record.raw);
    return record.state;
  }

  async set(sessionId: string, state: SessionState): Promise<void> {
    const serialized = serializeSessionState(state);
    assertSerializedSessionState(serialized);
    if (state.sessionId !== sessionId) throw new TypeError("Invalid session identity");
    const record = await this.readRecord(sessionId, "set");
    if (record && record.state.tenantId !== state.tenantId) throw new SessionStoreError("corrupt", "set");
    // Redis answered: a lost snapshot CAS is a concurrent replacement, not an outage.
    if (!await this.conditional(SET_SNAPSHOT_SCRIPT, sessionId, [
      record?.raw ?? "", record ? "1" : "0", JSON.stringify(serialized), String(this.ttlMs),
    ], "set")) throw new Error("Session generation conflict");
  }

  async delete(sessionId: string, tenantId?: string): Promise<void> {
    const record = await this.readRecord(sessionId, "delete");
    if (!record || (tenantId !== undefined && record.state.tenantId !== tenantId)) return;
    if (!await this.conditional(DELETE_SNAPSHOT_SCRIPT, sessionId, [record.raw], "delete")) {
      throw new Error("Session generation conflict");
    }
  }

  async list(): Promise<string[]> {
    try {
      const client = await this.ensureClient();
      const pattern = `${this.keyPrefix}:session:*`;
      const sessionIds: string[] = [];
      let cursor = "0";
      do {
        const [nextCursor, keys] = await client.scan(cursor, "MATCH", pattern, "COUNT", 100);
        cursor = nextCursor;
        for (const key of keys) {
          if (key.startsWith(`${this.keyPrefix}:session:`)) sessionIds.push(this.sessionIdFromKey(key));
        }
      } while (cursor !== "0");
      return sessionIds;
    } catch (error) {
      throw new SessionStoreUnavailableError("list", error);
    }
  }

  async cleanup(maxAgeMs: number): Promise<number> {
    let removed = 0;
    const now = Date.now();
    let sessionIds: string[];
    try { sessionIds = await this.list(); }
    catch (error) { throw new SessionStoreUnavailableError("cleanup", error); }
    for (const sessionId of sessionIds) {
      try {
        const record = await this.readRecord(sessionId, "cleanup");
        if (record && now - record.state.lastAccessedAt > maxAgeMs &&
            await this.conditional(DELETE_SNAPSHOT_SCRIPT, sessionId, [record.raw], "cleanup")) removed++;
      } catch (error) {
        if (isSessionStoreError(error) && error.kind === "corrupt") continue;
        throw error;
      }
    }
    return removed;
  }

  /**
   * Gracefully close the Redis connection.
   * Call this during server shutdown for clean resource release.
   */
  async disconnect(): Promise<void> {
    const pending = this.connectPromise;
    if (pending) await pending.catch(() => {});
    if (this.connectPromise === pending) this.connectPromise = null;
    const client = this.client;
    this.client = null;
    if (!client) return;
    try {
      await client.quit();
    } catch {
      // Best effort, but always force-close a failed client below.
    } finally {
      client.disconnect();
    }
  }

  /**
   * Get the configured Redis URL. Useful for testing.
   */
  getUrl(): string {
    return this.url;
  }

  /**
   * Get the configured key prefix. Useful for testing.
   */
  getKeyPrefix(): string {
    return this.keyPrefix;
  }

  /**
   * Get the configured TTL in milliseconds. Useful for testing.
   */
  getTtlMs(): number {
    return this.ttlMs;
  }
}
