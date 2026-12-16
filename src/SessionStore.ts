/**
 * SessionStore — Pluggable session state persistence interface for EVOKORE-MCP.
 *
 * Implementations provide the storage backend for SessionIsolation.
 * The default MemorySessionStore replicates the original in-memory behavior.
 * FileSessionStore adds single-node persistence without external dependencies.
 *
 * Session state is serialized as a plain object for storage; Set and Map fields
 * are converted to arrays/objects during serialization and restored on read.
 */

import type { SessionState } from "./SessionIsolation";
import { isDeepStrictEqual } from "node:util";

/**
 * Serializable representation of SessionState for storage backends.
 * Set<string> becomes string[], Map<K,V> becomes Record<string, V>.
 */
export interface SerializedSessionState {
  sessionId: string;
  generation?: string;
  revision?: number;
  createdAt: number;
  lastAccessedAt: number;
  activatedTools: string[];
  role: string | null;
  rateLimitCounters: Record<string, { tokens: number; lastRefillAt: number }>;
  metadata: Record<string, unknown>;
  /** Optional tenant identifier (OAuth `sub` claim). Undefined for single-operator deployments. */
  tenantId?: string;
}

/** Validate durable records before migration, authorization, or age-based cleanup. */
export function assertSerializedSessionState(data: unknown): asserts data is SerializedSessionState {
  const object = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === "object" && !Array.isArray(value);
  const timestamp = (value: unknown): value is number =>
    typeof value === "number" && Number.isFinite(value) && value >= 0;
  if (!object(data) || typeof data.sessionId !== "string" || !data.sessionId.length ||
      !timestamp(data.createdAt) || !timestamp(data.lastAccessedAt) ||
      !Array.isArray(data.activatedTools) || !data.activatedTools.every(tool => typeof tool === "string") ||
      (data.role !== null && typeof data.role !== "string") ||
      !object(data.rateLimitCounters) || !object(data.metadata) ||
      (data.tenantId !== undefined && typeof data.tenantId !== "string")) {
    throw new TypeError("Invalid serialized session state");
  }
  for (const counter of Object.values(data.rateLimitCounters)) {
    if (!object(counter) || typeof counter.tokens !== "number" || !Number.isFinite(counter.tokens) ||
        !timestamp(counter.lastRefillAt)) throw new TypeError("Invalid session rate-limit counter");
  }
  if (data.generation !== undefined || data.revision !== undefined) {
    validateSessionVersion({ generation: data.generation as string, revision: data.revision as number, tenantId: data.tenantId as string | undefined });
  }
}

/**
 * Convert a live SessionState (with Set/Map) to a plain serializable object.
 */
export function serializeSessionState(state: SessionState): SerializedSessionState {
  return {
    sessionId: state.sessionId,
    ...(state.generation !== undefined ? { generation: state.generation } : {}),
    ...(state.revision !== undefined ? { revision: state.revision } : {}),
    createdAt: state.createdAt,
    lastAccessedAt: state.lastAccessedAt,
    activatedTools: Array.from(state.activatedTools),
    role: state.role,
    rateLimitCounters: Object.fromEntries(state.rateLimitCounters),
    metadata: Object.fromEntries(state.metadata),
    tenantId: state.tenantId,
  };
}

/**
 * Restore a serialized session object back into a live SessionState.
 */
export function deserializeSessionState(data: SerializedSessionState): SessionState {
  assertSerializedSessionState(data);
  return {
    sessionId: data.sessionId,
    ...(data.generation !== undefined ? { generation: data.generation } : {}),
    ...(data.revision !== undefined ? { revision: data.revision } : {}),
    createdAt: data.createdAt,
    lastAccessedAt: data.lastAccessedAt,
    activatedTools: new Set(data.activatedTools),
    role: data.role,
    rateLimitCounters: new Map(Object.entries(data.rateLimitCounters)),
    metadata: new Map(Object.entries(data.metadata)),
    tenantId: data.tenantId,
  };
}

/**
 * Pluggable session store interface.
 *
 * All methods are async to support both in-memory and I/O-backed implementations.
 */
export interface SessionStore {
  /** Retrieve an addressed session. Missing/out-of-namespace returns undefined; backend failures reject. */
  get(sessionId: string, tenantId?: string): Promise<SessionState | undefined>;

  /** Persist valid state. Durable backends refuse corrupt records or conflicting concurrent replacements. */
  set(sessionId: string, state: SessionState): Promise<void>;

  /** Delete only the addressed namespace; durable backends retain malformed records and reject failures. */
  delete(sessionId: string, tenantId?: string): Promise<void>;

  /** List all stored session IDs. */
  list(): Promise<string[]>;

  /**
   * Remove sessions whose lastAccessedAt is older than maxAgeMs from now.
   * Returns the number of sessions removed.
   */
  cleanup(maxAgeMs: number): Promise<number>;

  /**
   * Gracefully release any underlying connections or resources.
   * Called during server shutdown. Optional — stores that hold no
   * external connections (e.g. MemorySessionStore) may omit this.
   */
  disconnect?(): Promise<void>;
}

const SESSION_STORE_OPERATIONS: Readonly<Record<string, true>> = {
  get: true, set: true, delete: true, list: true, cleanup: true, createIfAbsent: true,
  updateIfCurrent: true, deleteIfCurrent: true, upgradeLegacyIfCurrent: true, deserialize: true,
};

/** Bounded public metadata; persisted bytes and backend diagnostics stay private. */
export class SessionStoreError extends Error {
  readonly code = "SESSION_STORE_ERROR";
  readonly operation: string;
  constructor(readonly kind: "corrupt" | "unavailable", operation: string, readonly cause?: unknown) {
    super(kind === "corrupt" ? "Stored session is corrupt" : "Session store unavailable");
    this.name = "SessionStoreError";
    this.operation = Object.hasOwn(SESSION_STORE_OPERATIONS, operation) ? operation : "unknown";
  }
}

/** A backend could not establish the requested session state. */
export class SessionStoreUnavailableError extends SessionStoreError {
  constructor(operation = "get", cause?: unknown) {
    super("unavailable", operation, cause);
    this.name = "SessionStoreUnavailableError";
  }
}

/** Also recognize errors from independently compiled custom session stores. */
export function isSessionStoreError(value: unknown): value is SessionStoreError {
  if (value instanceof SessionStoreError) return true;
  if (!value || typeof value !== "object") return false;
  const error = value as Partial<SessionStoreError>;
  return error.code === "SESSION_STORE_ERROR" && (error.kind === "corrupt" || error.kind === "unavailable");
}

export function sessionStoreErrorMetadata(error: SessionStoreError): { kind: "corrupt" | "unavailable"; operation: string; retryable: boolean } {
  const kind = error.kind === "corrupt" ? "corrupt" : "unavailable";
  return {
    kind,
    operation: Object.hasOwn(SESSION_STORE_OPERATIONS, error.operation) ? error.operation : "unknown",
    retryable: kind === "unavailable",
  };
}

/** Conditional operations required for durable generation ownership. */
export interface SessionVersion {
  generation: string;
  revision: number;
  tenantId?: string;
}
export interface VersionedSessionStore extends SessionStore {
  upgradeLegacyIfCurrent(sessionId: string, expected: SessionState, generation: string): Promise<boolean>;
  createIfAbsent(sessionId: string, state: SessionState): Promise<boolean>;
  updateIfCurrent(sessionId: string, state: SessionState, expected: SessionVersion): Promise<boolean>;
  deleteIfCurrent(sessionId: string, expected: SessionVersion): Promise<boolean>;
}

/** Legacy unconditional stores cannot establish durable session ownership. */
export function assertAtomicSessionStore(store: SessionStore): asserts store is VersionedSessionStore {
  for (const method of ['createIfAbsent', 'updateIfCurrent', 'deleteIfCurrent', 'upgradeLegacyIfCurrent'] as const) {
    if (typeof (store as Partial<VersionedSessionStore>)[method] !== 'function') {
      throw new Error(`Session store requires atomic session operations: missing ${method}`);
    }
  }
}

/** The migration adds ownership tokens without changing any legacy payload. */
export function legacySessionUpgrade(sessionId: string, expected: SessionState, generation: string): SessionState {
  if (expected.sessionId !== sessionId || expected.generation !== undefined || expected.revision !== undefined) {
    throw new Error("Invalid legacy session version");
  }
  validateSessionVersion({generation,revision:0,tenantId:expected.tenantId});
  const snapshot = deserializeSessionState(JSON.parse(JSON.stringify(serializeSessionState(expected))));
  if (!isDeepStrictEqual(serializeSessionState(snapshot), serializeSessionState(expected))) throw new Error("Invalid legacy JSON payload");
  return {...snapshot,generation,revision:0};
}

export function sameLegacySession(current: SessionState, expected: SessionState): boolean {
  return current.generation === undefined && current.revision === undefined &&
    isDeepStrictEqual(serializeSessionState(current), serializeSessionState(expected));
}

/** Shared validation for generation-aware backends. Deletion permits the last safe revision. */
export function validateSessionVersion(expected: SessionVersion, increment = false): void {
  if (typeof expected.generation !== "string" || expected.generation.length === 0 ||
      !Number.isSafeInteger(expected.revision) || expected.revision < 0 ||
      (expected.tenantId !== undefined && typeof expected.tenantId !== "string")) {
    throw new Error("Invalid expected session version");
  }
  if (increment && expected.revision === Number.MAX_SAFE_INTEGER) throw new Error("Session revision exhausted");
}
