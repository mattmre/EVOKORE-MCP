/**
 * FileSessionStore — File-based session store implementation.
 *
 * Stores each session as a JSON file in a configurable directory
 * (default: ~/.evokore/session-store/). Suitable for single-node
 * persistence without external dependencies like Redis.
 *
 * Each session is stored as {sessionId}.json. Serialization handles
 * Set and Map conversion via the shared serialize/deserialize helpers.
 *
 * All I/O uses fs.promises for async operation.
 */

import fs from "fs/promises";
import path from "path";
import { createHash } from "node:crypto";
import {legacySessionUpgrade} from "../SessionStore";
import {isDeepStrictEqual} from "node:util";

import type { SessionState } from "../SessionIsolation";
import { resolveTenantSessionDir } from "../SessionIsolation";
import type { VersionedSessionStore, SessionVersion, SerializedSessionState } from "../SessionStore";
import { acquireSessionFileLock } from "../sessionFileLock";
import { serializeSessionState, deserializeSessionState, validateSessionVersion, assertSerializedSessionState, SessionStoreError, SessionStoreUnavailableError, isSessionStoreError } from "../SessionStore";
import { resolveEvokoreHome } from "../evokoreHome";
import { isLegitimatelyMissingStateFile } from "../stateFileStatus";
import { atomicReplace, readFileRetry, retryAsync } from "../atomicReplace";
import type { Dirent } from "fs";

function defaultStoreDir(): string {
  return path.join(resolveEvokoreHome(), "session-store");
}

const errnoCode = (error: unknown): string => String((error as NodeJS.ErrnoException | undefined)?.code ?? "");

export interface UnlinkIfPresentOptions {
  platform?: NodeJS.Platform;
  unlink?: (file: string) => Promise<void>;
  sleepAsync?: (ms: number) => Promise<void>;
  isMissing?: (file: string) => boolean;
}

/**
 * unlink that treats ONLY a legitimately absent file as already gone (S5-5): a raw ENOENT counts when the nearest
 * existing ancestor is a directory, never when a regular file stands where a parent should be (win32 reports ENOENT
 * there, POSIX ENOTDIR). On win32 ONLY a transient EPERM/EACCES/EBUSY (a reader or scanner holds the record) is
 * retried with the shared bounded backoff; any other error, and the last retry's, is rethrown unchanged. Returns
 * whether this call removed the file. `platform`, `unlink`, `sleepAsync` and `isMissing` are injectable so both
 * branches run on every host.
 */
export async function unlinkIfPresent(file: string, o: UnlinkIfPresentOptions = {}): Promise<boolean> {
  const unlink = o.unlink ?? ((target: string) => fs.unlink(target));
  try {
    await retryAsync(() => unlink(file), { platform: o.platform, sleepAsync: o.sleepAsync }); // the shared W0 backoff (src/atomicReplace.ts), not a private copy
    return true;
  } catch (error) {
    if (errnoCode(error) === "ENOENT" && (o.isMissing ?? isLegitimatelyMissingStateFile)(file)) return false;
    throw error;
  }
}

export interface FileSessionStoreOptions {
  /**
   * Directory to store session JSON files. Defaults to ~/.evokore/session-store/.
   * When `EVOKORE_TENANT_SCOPING=true` and a session carries a `tenantId`,
   * writes are redirected to `{EVOKORE_HOME}/tenants/{tenantId}/sessions/`
   * instead. The configured `directory` remains the legacy/default read path.
   */
  directory?: string;
}

export class FileSessionStore implements VersionedSessionStore {
  private directory: string;
  private initialized: boolean = false;
  private fileOps: Map<string, Promise<void>> = new Map();

  constructor(options?: FileSessionStoreOptions) {
    // Resolve at construct time so EVOKORE_HOME set before require still works
    // when tests mutate env then construct.
    this.directory = options?.directory ?? defaultStoreDir();
  }

  /**
   * Ensure the storage directory exists. Called lazily on first write.
   */
  private async ensureDir(dir: string = this.directory): Promise<void> {
    if (dir === this.directory && this.initialized) return;
    await fs.mkdir(dir, { recursive: true });
    if (dir === this.directory) {
      this.initialized = true;
    }
  }

  private safeSessionName(sessionId: string): string {
    // Sanitize session ID to be filesystem-safe (replace non-alphanumeric except hyphens/underscores)
    return sessionId.replace(/[^a-zA-Z0-9_-]/g, "_");
  }


  /**
   * Resolve the concrete file path for a session, honoring tenant scoping.
   * When `EVOKORE_TENANT_SCOPING=true` and a session carries a `tenantId`,
   * writes are redirected to `{EVOKORE_HOME}/tenants/{tenantId}/sessions/`
   * instead. The configured `directory` remains the legacy/default read path.
   */
  private tenantSessionFilePath(sessionId: string, tenantId?: string): string {
    const safeName = this.safeSessionName(sessionId);
    if (process.env.EVOKORE_TENANT_SCOPING === "true" && tenantId !== undefined) {
      return path.join(resolveTenantSessionDir(tenantId), `${safeName}.json`);
    }
    return path.join(this.directory, `${safeName}.json`);
  }

  private tempFilePath(filePath: string): string {
    const uniqueSuffix = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    return `${filePath}.${uniqueSuffix}.tmp`;
  }

  private async waitForPendingFileOp(filePath: string): Promise<void> {
    const pending = this.fileOps.get(filePath);
    if (pending) {
      await pending.catch(() => {});
    }
  }

  private async queueFileOp(filePath: string, operation: () => Promise<void>, operationName: string): Promise<void> {
    const previous = this.fileOps.get(filePath) ?? Promise.resolve();
    const current = previous
      .catch(() => {})
      .then(async () => {
        try {
          const slot = createHash("sha256").update(path.basename(filePath).toLowerCase()).digest()[0] & 63;
          const release = await acquireSessionFileLock(path.join(path.dirname(filePath), ".evokore-session-locks", `${slot}.lock`));
          try { await operation(); } finally { await release(); }
        } catch (error) {
          if (isSessionStoreError(error)) throw error;
          throw new SessionStoreUnavailableError(operationName, error);
        }
      });

    this.fileOps.set(filePath, current);

    try {
      await current;
    } finally {
      if (this.fileOps.get(filePath) === current) {
        this.fileOps.delete(filePath);
      }
    }
  }

  /** Missing is distinct from an unreadable or malformed durable record. */
  private async readStoredFile(filePath: string, sessionId: string | undefined, operation: string): Promise<SerializedSessionState | undefined> {
    let content: string;
    try {
      content = await readFileRetry(filePath, "utf8"); // win32: transient EPERM/EBUSY is retried; ENOENT still throws at once
    } catch (error: unknown) {
      // ENOENT is "missing" only when the nearest existing ancestor is a
      // directory. Windows reports ENOENT for a child under a regular file,
      // and a vanished or unreachable parent is an unavailable store.
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT" && isLegitimatelyMissingStateFile(filePath)) return undefined;
      throw new SessionStoreUnavailableError(operation === "deserialize" ? "get" : operation, error);
    }
    try {
      const data: unknown = JSON.parse(content);
      assertSerializedSessionState(data);
      if ((sessionId !== undefined && data.sessionId !== sessionId) ||
          path.basename(filePath) !== `${this.safeSessionName(data.sessionId)}.json`) throw new TypeError("Invalid stored session identity");
      return data;
    } catch (error) {
      throw new SessionStoreError("corrupt", operation, error);
    }
  }

  async get(sessionId: string, tenantId?: string): Promise<SessionState | undefined> {
    const filePath = this.tenantSessionFilePath(sessionId, tenantId);
    await this.waitForPendingFileOp(filePath);
    const data = await this.readStoredFile(filePath, sessionId, "deserialize");
    if (!data || (process.env.EVOKORE_TENANT_SCOPING === "true" && tenantId !== undefined && data.tenantId !== tenantId)) return undefined;
    return deserializeSessionState(data);
  }

  private async writeVersioned(filePath: string, content: string): Promise<void> {
    await atomicReplace(filePath, content, { tmpPath: this.tempFilePath(filePath) });
  }

  async createIfAbsent(sessionId: string, state: SessionState): Promise<boolean> {
    if (state.sessionId !== sessionId || state.revision !== 0) throw new Error("Invalid initial session version");
    validateSessionVersion({ generation: state.generation!, revision: state.revision, tenantId: state.tenantId });
    const filePath = this.tenantSessionFilePath(sessionId, state.tenantId);
    const serialized = serializeSessionState(state);
    assertSerializedSessionState(serialized);
    const content = JSON.stringify(serialized);
    let created = false;
    await this.queueFileOp(filePath, async () => {
      if (await this.readStoredFile(filePath, sessionId, "createIfAbsent")) return;
      await this.writeVersioned(filePath, content); created = true;
    }, "createIfAbsent");
    return created;
  }

  async upgradeLegacyIfCurrent(sessionId: string, expected: SessionState, generation: string): Promise<boolean> {
    const upgraded = legacySessionUpgrade(sessionId, expected, generation);
    const content = JSON.stringify(serializeSessionState(upgraded));
    const filePath = this.tenantSessionFilePath(sessionId, expected.tenantId);
    // Capture the expected payload before waiting for the cross-process lock.
    const snapshot = JSON.parse(JSON.stringify(serializeSessionState(expected)));
    let changed = false;
    await this.queueFileOp(filePath, async () => {
      const current = await this.readStoredFile(filePath, sessionId, "upgradeLegacyIfCurrent");
      if (!current || current.tenantId !== expected.tenantId || !isDeepStrictEqual(current, snapshot)) return;
      await this.writeVersioned(filePath, content);
      changed = true;
    }, "upgradeLegacyIfCurrent");
    return changed;
  }

  async updateIfCurrent(sessionId: string, state: SessionState, expected: SessionVersion): Promise<boolean> {
    validateSessionVersion(expected, true);
    if (state.sessionId !== sessionId || state.generation !== expected.generation || state.revision !== expected.revision || state.tenantId !== expected.tenantId) return false;
    const filePath = this.tenantSessionFilePath(sessionId, expected.tenantId);
    const serialized = serializeSessionState({ ...state, revision: expected.revision + 1 });
    assertSerializedSessionState(serialized);
    const content = JSON.stringify(serialized);
    let updated = false;
    await this.queueFileOp(filePath, async () => {
      const current = await this.readStoredFile(filePath, sessionId, "updateIfCurrent");
      if (!current) return;
      if (current.generation !== expected.generation || current.revision !== expected.revision || current.tenantId !== expected.tenantId) return;
      await this.writeVersioned(filePath, content); updated = true;
    }, "updateIfCurrent");
    return updated;
  }

  async deleteIfCurrent(sessionId: string, expected: SessionVersion): Promise<boolean> {
    validateSessionVersion(expected);
    const filePath = this.tenantSessionFilePath(sessionId, expected.tenantId);
    let deleted = false;
    await this.queueFileOp(filePath, async () => {
      const current = await this.readStoredFile(filePath, sessionId, "deleteIfCurrent");
      if (!current) return;
      if (current.generation !== expected.generation || current.revision !== expected.revision || current.tenantId !== expected.tenantId) return;
      deleted = await unlinkIfPresent(filePath);
    }, "deleteIfCurrent");
    return deleted;
  }

  async set(sessionId: string, state: SessionState): Promise<void> {
    const filePath = this.tenantSessionFilePath(sessionId, state.tenantId);
    const targetDir = path.dirname(filePath);
    const serialized = serializeSessionState(state);
    assertSerializedSessionState(serialized);
    if (state.sessionId !== sessionId) throw new TypeError("Invalid session identity");
    const content = JSON.stringify(serialized, null, 2);

    await this.queueFileOp(filePath, async () => {
      await this.ensureDir(targetDir);
      const current = await this.readStoredFile(filePath, sessionId, "set");
      if (current && current.tenantId !== state.tenantId) throw new SessionStoreError("corrupt", "set");
      await this.writeVersioned(filePath, content);
    }, "set");
  }

  async delete(sessionId: string, tenantId?: string): Promise<void> {
    const filePath = this.tenantSessionFilePath(sessionId, tenantId);
    await this.queueFileOp(filePath, async () => {
      const current = await this.readStoredFile(filePath, sessionId, "delete");
      if (!current || (tenantId !== undefined && current.tenantId !== tenantId)) return;
      await unlinkIfPresent(filePath);
    }, "delete");
  }

  /**
   * Record file names in the flat directory. Only a legitimately absent directory is "no sessions" (S5-5); any other
   * readdir error is an unavailable store, never an empty one. Directories are skipped (S5-6: files only), so a
   * directory named `x.json` cannot poison list()/cleanup() with an EISDIR read.
   */
  private async recordFileNames(operation: "list" | "cleanup"): Promise<string[]> {
    let entries: Dirent[];
    try {
      entries = await fs.readdir(this.directory, { withFileTypes: true });
    } catch (error: unknown) {
      if (errnoCode(error) === "ENOENT" && isLegitimatelyMissingStateFile(this.directory)) return [];
      throw new SessionStoreUnavailableError(operation, error);
    }
    const names: string[] = [];
    for (const entry of entries) {
      if (!entry.name.endsWith(".json") || entry.name.endsWith(".tmp") || entry.isDirectory()) continue;
      if (entry.isSymbolicLink()) {
        // A link is a record only when its target is a file. A directory target, or a dangling link/junction (ENOENT/ENOTDIR/ELOOP), is not a session
        // file: listing it would make cleanup() fail on an entry no store operation can ever read. Any other stat error is an unavailable store.
        try { if ((await fs.stat(path.join(this.directory, entry.name))).isDirectory()) continue; }
        catch (error) { if (["ENOENT", "ENOTDIR", "ELOOP"].includes(errnoCode(error))) continue; throw new SessionStoreUnavailableError(operation, error); }
      }
      names.push(entry.name);
    }
    return names;
  }

  async list(): Promise<string[]> {
    // The sanitized file name is the id; reading every file for the real sessionId would be costly.
    return (await this.recordFileNames("list")).map((entry) => entry.slice(0, -5));
  }

  async cleanup(maxAgeMs: number): Promise<number> {
    const now = Date.now();
    let removed = 0;
    const unavailable: unknown[] = [];

    for (const entry of await this.recordFileNames("cleanup")) {
      const filePath = path.join(this.directory, entry);
      try {
        await this.queueFileOp(filePath, async () => {
          const data = await this.readStoredFile(filePath, undefined, "cleanup");
          if (data && (now - data.lastAccessedAt) > maxAgeMs && await unlinkIfPresent(filePath)) removed++;
        }, "cleanup");
      } catch (error) {
        if (isSessionStoreError(error) && error.kind === "corrupt") continue;
        if (!isSessionStoreError(error)) throw error;
        unavailable.push(error.cause ?? error); // one unreadable record must not starve the sweep of every later one; reported below
      }
    }

    if (unavailable.length) throw new SessionStoreUnavailableError("cleanup", unavailable.length === 1 ? unavailable[0] : new AggregateError(unavailable, `${unavailable.length} session records could not be cleaned`));
    return removed;
  }
  /**
   * Get the configured storage directory path. Useful for testing.
   */
  getDirectory(): string {
    return this.directory;
  }
}
