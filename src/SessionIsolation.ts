/**
 * SessionIsolation — Multi-tenant session isolation for EVOKORE-MCP HTTP mode.
 *
 * Each HTTP connection (identified by a unique session ID from
 * StreamableHTTPServerTransport) gets an isolated SessionState that
 * stores activated tools, role, rate limit counters, and custom metadata.
 *
 * Sessions have a configurable TTL (default 1 hour) and are cleaned up
 * automatically when accessed or via explicit cleanExpired() calls.
 *
 * Supports pluggable session stores via the SessionStore interface.
 * When a store is provided, session state is persisted on create/destroy
 * and can be loaded back on demand. The in-memory Map remains the primary
 * fast-path for all synchronous operations.
 *
 * Default behavior (no store argument) uses MemorySessionStore,
 * which is functionally identical to the original in-memory implementation.
 */

// @AI:NAV[SEC:imports] Import declarations
import path from "path";
import os from "os";
import crypto from "crypto";
import { isDeepStrictEqual } from "node:util";

import { type SessionStore, type VersionedSessionStore, type SessionVersion, SessionStoreError, SessionStoreUnavailableError, isSessionStoreError, assertSerializedSessionState, serializeSessionState, deserializeSessionState, validateSessionVersion, legacySessionUpgrade, assertAtomicSessionStore } from "./SessionStore";
import { SessionLifecycle, type SessionLease } from "./SessionLifecycle";
import { MemorySessionStore } from "./stores/MemorySessionStore";
import { AuditLog } from "./AuditLog";
// @AI:NAV[END:imports]

const DEFAULT_SESSION_TTL_MS = 60 * 60 * 1000; // 1 hour

/**
 * Resolve the EVOKORE runtime home directory, honoring the EVOKORE_HOME
 * override used by SessionManifest and hook scripts. Resolved at call time
 * (not module-load time) so tests can flip the env var between cases.
 */
// @AI:NAV[SEC:function-evokorehome] function evokoreHome
function evokoreHome(): string {
  // Lazy require keeps circular-import risk low with SessionManifest/evokoreHome.
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { resolveEvokoreHome } = require("./evokoreHome") as typeof import("./evokoreHome");
    return resolveEvokoreHome();
  } catch {
    return process.env.EVOKORE_HOME ?? path.join(os.homedir(), ".evokore");
  }
}
// @AI:NAV[END:function-evokorehome]

/**
 * Sanitize a tenantId for safe use as a single path component.
 * Keeps only the alphanumeric and hyphen characters allowed by ADR 0003;
 * replaces every other character (including path separators and dot
 * segments) with underscores. Transformed values carry a reserved underscore
 * and a digest so they cannot collide with an untransformed ID.
 * The result is truncated to 128 characters to bound filesystem path length.
 */
// @AI:NAV[SEC:function-sanitizetenantid] function sanitizeTenantId
export function sanitizeTenantId(tenantId: string): string {
  const readable = tenantId.replace(/[^a-zA-Z0-9-]/g, "_");
  if (/^[a-zA-Z0-9-]{1,128}$/.test(tenantId)) {
    return tenantId;
  }
  // Preserve a readable prefix while making every transformed tenant
  // identity collision-resistant, including empty, reserved, slash-containing,
  // and truncated IDs. Every transformed value includes an underscore: either
  // from a replacement character or a reserved marker that cannot occur in
  // an untransformed ADR 0003 ID.
  const digest = crypto.createHash("sha256").update(tenantId, "utf8").digest("hex").slice(0, 16);
  const prefix = readable.slice(0, 111);
  const marker = prefix.includes("_") ? "" : "_";
  return `${marker}${prefix.slice(0, 111 - marker.length)}-${digest}`;
}
// @AI:NAV[END:function-sanitizetenantid]

/**
 * Resolve the per-tenant sessions directory.
 *
 * When `EVOKORE_TENANT_SCOPING` is unset (or `tenantId` is missing), returns
 * the legacy flat layout `{EVOKORE_HOME}/sessions`. When scoping is enabled
 * and a tenantId is provided (including an empty identity), returns
 * `{EVOKORE_HOME}/tenants/{sanitized-tenantId}/sessions`.
 *
 * This is exported as a free function so stores and hook scripts can share
 * the same path-resolution logic without requiring a SessionIsolation
 * instance.
 */
// @AI:NAV[SEC:function-resolvetenantsessiondir] function resolveTenantSessionDir
export function resolveTenantSessionDir(tenantId?: string): string {
  const base = path.join(evokoreHome(), "sessions");
  if (process.env.EVOKORE_TENANT_SCOPING !== "true" || tenantId === undefined) {
    return base;
  }
  const safe = sanitizeTenantId(tenantId);
  return path.join(evokoreHome(), "tenants", safe, "sessions");
}
// @AI:NAV[END:function-resolvetenantsessiondir]

// @AI:NAV[SEC:interface-sessionstate] interface SessionState
export interface SessionState {
  /** Unique session identifier (typically a UUID from the HTTP transport). */
  sessionId: string;
  generation?: string;
  revision?: number;

  /** Timestamp (ms since epoch) when this session was created. */
  createdAt: number;

  /** Timestamp (ms since epoch) of the last access to this session. */
  lastAccessedAt: number;

  /** Set of activated tool names for this session's dynamic discovery. */
  activatedTools: Set<string>;

  /** RBAC role for this session, or null for flat permissions. */
  role: string | null;

  /** Per-tool rate limit counters: tool name -> { tokens, lastRefill }. */
  rateLimitCounters: Map<string, { tokens: number; lastRefillAt: number }>;

  /** Arbitrary metadata that integrations can attach to a session. */
  metadata: Map<string, unknown>;

  /**
   * Optional tenant identifier, sourced from the OAuth JWT `sub` claim.
   * When set and `EVOKORE_TENANT_SCOPING=true`, session artifacts are
   * namespaced under `~/.evokore/tenants/{tenantId}/sessions/`.
   */
  tenantId?: string;
}
// @AI:NAV[END:interface-sessionstate]

// @AI:NAV[SEC:interface-sessionisolationoptions] interface SessionIsolationOptions
export interface SessionIsolationOptions {
  /** Session time-to-live in milliseconds. Defaults to EVOKORE_SESSION_TTL_MS env var or 1 hour. */
  ttlMs?: number;

  /** Maximum number of concurrent sessions. When exceeded, the least-recently-accessed session is evicted. Defaults to 100. */
  maxSessions?: number;

  /** Optional pluggable session store for persistence. Defaults to MemorySessionStore. */
  store?: SessionStore;
}
// @AI:NAV[END:interface-sessionisolationoptions]

const DEFAULT_MAX_SESSIONS = 100;

// @AI:NAV[SEC:class-sessionisolation] class SessionIsolation
export class SessionIsolation {
  private sessions: Map<string, SessionState> = new Map();
  private pendingRoleWrites = new Map<string, number>();
  private roleWriteEpoch = 0;
  private lifecycle = new SessionLifecycle();
  private evictionWrites = new Map<string, Promise<void>>();
  private failedEvictionStates = new Map<string, SessionState>();
  private unpersistedStates = new WeakSet<SessionState>();
  private durableVersions = new Map<string, SessionVersion & {lastAccessedAt: number}>();
  private expiryChecks = new Map<string, Promise<void>>();
  private ambiguousWrites = new WeakMap<SessionState, {snapshot: SessionState; expected?: SessionVersion}>();

  /** Normalize custom and built-in store reads before using durable authority. */
  private async readStoreState(sessionId: string, tenantId?: string): Promise<SessionState | undefined> {
    let state: SessionState | undefined;
    try {
      state = await this.store.get(sessionId, tenantId);
    } catch (error) {
      if (isSessionStoreError(error)) throw error;
      throw new SessionStoreUnavailableError("get", error);
    }
    if (state === undefined) return undefined;
    try {
      assertSerializedSessionState(serializeSessionState(state));
      if (state.sessionId !== sessionId) throw new TypeError("Invalid stored session identity");
    } catch (error) {
      throw new SessionStoreError("corrupt", "deserialize", error);
    }
    return state;
  }

  private async readStoredSession(sessionId: string, tenantId?: string | null): Promise<SessionState | undefined> {
    const store = this.store as Partial<VersionedSessionStore> & SessionStore;
    for (let attempt = 0; attempt < 3; attempt++) {
      const state = await this.readStoreState(sessionId, tenantId ?? undefined);
      if (!state) return undefined;
      if (!this.isTenantOwner(state, tenantId)) return state;
      if (state.generation !== undefined || state.revision !== undefined) {
        validateSessionVersion({generation:state.generation!,revision:state.revision!,tenantId:state.tenantId});
        return state;
      }
      if (!store.upgradeLegacyIfCurrent) throw new Error("Session store requires atomic legacy migration");
      const upgraded = legacySessionUpgrade(sessionId, state, crypto.randomUUID());
      try {
        if (await store.upgradeLegacyIfCurrent(sessionId, state, upgraded.generation!)) return upgraded;
      } catch (error) {
        const recovered = await this.readStoreState(sessionId, tenantId ?? undefined);
        if (recovered && isDeepStrictEqual(serializeSessionState(recovered), serializeSessionState(upgraded))) return recovered;
        if (isSessionStoreError(error)) throw error;
        throw new SessionStoreUnavailableError("upgradeLegacyIfCurrent", error);
      }
      // A concurrent migration or legacy write won. Read its current state;
      // never install the stale payload with an unconditional write.
    }
    throw new SessionStoreUnavailableError();
  }

  private async readSessionForCurrentLease(sessionId: string, lease: SessionLease, tenantId?: string | null): Promise<SessionState | undefined> {
    const owner = this.durableVersions.get(sessionId);
    if (owner && tenantId !== undefined && owner.tenantId !== (tenantId ?? undefined)) return undefined;
    const pending = lease.pending;
    await pending.catch(() => {});
    if (!this.lifecycle.isActive(lease)) return undefined;
    if (lease.pending !== pending) throw new SessionStoreUnavailableError();
    const expected = this.durableVersions.get(sessionId);
    const readTenant = tenantId === undefined && expected ? expected.tenantId ?? null : tenantId;
    const state = await this.readStoredSession(sessionId, readTenant);
    if (!this.lifecycle.isActive(lease)) return undefined;
    if (lease.pending !== pending) throw new SessionStoreUnavailableError();
    if (expected && (!state || state.generation !== expected.generation || state.tenantId !== expected.tenantId)) {
      this.invalidateLocalSession(lease);
      return undefined;
    }
    return state;
  }

  private acceptCommittedSessionWrite(state: SessionState, snapshot: SessionState): void {
    state.revision = snapshot.revision;
    this.unpersistedStates.delete(state);
    this.rememberSessionVersion(state);
    this.ambiguousWrites.delete(state);
  }

  private async recoverCommittedSessionWrite(state: SessionState): Promise<boolean> {
    const lease = this.lifecycle.get(state.sessionId);
    if (!lease || !this.lifecycle.isActive(lease)) return false;
    const attempt = this.ambiguousWrites.get(state);
    if (!attempt) return false;
    const stored = await this.readStoreState(state.sessionId, state.tenantId);
    if (!this.lifecycle.isActive(lease)) return false;
    if (!stored || !isDeepStrictEqual(serializeSessionState(stored), serializeSessionState(attempt.snapshot))) return false;
    this.acceptCommittedSessionWrite(state, attempt.snapshot);
    return true;
  }

  private async reconcileSessionWrite(sessionId: string, state: SessionState): Promise<void> {
    const attempt = this.ambiguousWrites.get(state);
    if (!attempt) return;
    const stored = await this.readStoreState(sessionId, state.tenantId);
    if (stored && isDeepStrictEqual(serializeSessionState(stored), serializeSessionState(attempt.snapshot))) {
      this.acceptCommittedSessionWrite(state, attempt.snapshot);
      return;
    }
    const expected = attempt.expected;
    if ((!expected && !stored) || (expected && stored && stored.generation === expected.generation &&
        stored.revision === expected.revision && stored.tenantId === expected.tenantId)) {
      this.ambiguousWrites.delete(state);
      return;
    }
    throw new Error("Session generation conflict");
  }

  private rememberSessionVersion(state: SessionState): void {
    if (state.generation !== undefined && state.revision !== undefined) {
      this.durableVersions.set(state.sessionId, {generation:state.generation, revision:state.revision, tenantId:state.tenantId,lastAccessedAt:state.lastAccessedAt});
    }
  }

  private async writeSessionState(sessionId: string, state: SessionState): Promise<void> {
    const store = this.store;
    assertAtomicSessionStore(store);
    if (!state.generation || state.revision === undefined) throw new Error("Session requires generation migration");
    await this.reconcileSessionWrite(sessionId, state);
    const snapshot = deserializeSessionState(JSON.parse(JSON.stringify(serializeSessionState(state))));
    if (this.unpersistedStates.has(state)) {
      this.ambiguousWrites.set(state, {snapshot});
      let created: boolean;
      try {
        created = await store.createIfAbsent(sessionId, snapshot);
      } catch (error) {
        if (isSessionStoreError(error)) throw error;
        throw new SessionStoreUnavailableError("createIfAbsent", error);
      }
      this.ambiguousWrites.delete(state);
      if (!created) throw new Error("Session generation conflict");
      this.unpersistedStates.delete(state);
      this.rememberSessionVersion(state);
      return;
    }
    const expected = { generation: state.generation, revision: state.revision, tenantId: state.tenantId };
    this.ambiguousWrites.set(state, {snapshot:{...snapshot,revision:expected.revision+1},expected});
    let updated: boolean;
    try {
      updated = await store.updateIfCurrent(sessionId, snapshot, expected);
    } catch (error) {
      if (isSessionStoreError(error)) throw error;
      throw new SessionStoreUnavailableError("updateIfCurrent", error);
    }
    this.ambiguousWrites.delete(state);
    if (!updated) throw new Error("Session generation conflict");
    state.revision = expected.revision + 1;
    this.rememberSessionVersion(state);
  }

  private async deleteSessionState(sessionId: string): Promise<void> {
    const store = this.store;
    assertAtomicSessionStore(store);
    const cached = this.sessions.get(sessionId) ?? this.failedEvictionStates.get(sessionId);
    if (cached) await this.reconcileSessionWrite(sessionId, cached);
    let expected: SessionVersion | undefined = this.durableVersions.get(sessionId);
    if (!expected) {
      const state = this.sessions.get(sessionId) ?? await this.readStoredSession(sessionId);
      if (!state) return;
      if (!state.generation || state.revision === undefined) throw new Error("Session requires generation migration");
      expected = {generation:state.generation,revision:state.revision,tenantId:state.tenantId};
    }
    if (!await store.deleteIfCurrent(sessionId, expected)) {
      // An already absent record is a completed deletion. Never retry with a
      // newer token: that would authorize removal of another node's revision.
      if (await this.readStoreState(sessionId, expected.tenantId)) throw new Error("Session generation conflict");
    }
  }

  captureSessionRequest(sessionId: string, allowClosing = false): { isCurrent: () => boolean; release: () => void } {
    const read = this.lifecycle.captureRead(sessionId);
    return {
      isCurrent: () => this.lifecycle.get(sessionId) === read.lease &&
        (read.lease.phase === "active" || (allowClosing && read.lease.phase === "closing")),
      release: read.release,
    };
  }

  isSessionClosing(sessionId: string): boolean { return this.lifecycle.get(sessionId)?.phase === "closing"; }
  isSessionDeletionPending(sessionId: string): boolean {
    return this.isSessionClosing(sessionId);
  }

  private invalidateLocalSession(lease: SessionLease): void {
    if (!this.lifecycle.isActive(lease)) return;
    const sessionId = lease.sessionId;
    this.lifecycle.invalidate(lease);
    this.sessions.delete(sessionId);
    this.roleCache.delete(sessionId);
    this.pendingRoleWrites.delete(sessionId);
    this.durableVersions.delete(sessionId);
    this.evictionWrites.delete(sessionId);
    this.failedEvictionStates.delete(sessionId);
  }

  private queueSessionWrite(sessionId: string, operation: () => Promise<void>): Promise<void> {
    if (this.isSessionClosing(sessionId)) return Promise.reject(new Error("Session is closing"));
    const lease = this.lifecycle.get(sessionId) ?? this.lifecycle.create(sessionId);
    return this.lifecycle.write(lease, operation);
  }

  async destroySessionDurably(sessionId: string, guard?: {isCurrent:()=>boolean}): Promise<void> {
    if (guard && !guard.isCurrent()) return;
    if (!this.lifecycle.get(sessionId) && !this.sessions.has(sessionId) && !this.roleCache.has(sessionId) && !this.durableVersions.has(sessionId)) return;
    try {
      const lease = this.lifecycle.get(sessionId) ?? this.lifecycle.create(sessionId);
      await this.lifecycle.remove(lease, async () => {
        await this.deleteSessionState(sessionId);
        // Clear the old generation while it is still closing. A new generation
        // cannot be created until remove releases its registry entry.
        this.evictionWrites.delete(sessionId);
        this.failedEvictionStates.delete(sessionId);
        this.sessions.delete(sessionId);
        this.roleCache.delete(sessionId);
        this.pendingRoleWrites.delete(sessionId);
        this.durableVersions.delete(sessionId);
      });
    } catch (error) {
      // Keep the fence and cached owner so only an authorized DELETE can retry.
      if (isSessionStoreError(error)) throw error;
      throw new SessionStoreUnavailableError("deleteIfCurrent", error);
    }
  }

  /**
   * Role cache that survives LRU memory eviction (ARCH-AEP H4).
   * When MAX_SESSIONS LRU drops a session from the in-memory Map while the
   * HTTP transport is still live, subsequent tool calls used to fall through
   * to flat RBAC (undefined role). Remembering the last role per sessionId
   * until explicit destroy/expiry closes that privilege-escalation window.
   */
  private roleCache: Map<string, string | null> = new Map();
  private ttlMs: number;
  private maxSessions: number;
  private store: SessionStore;

  constructor(options?: SessionIsolationOptions) {
    const envTtl = Number(process.env.EVOKORE_SESSION_TTL_MS);
    this.ttlMs = options?.ttlMs
      ?? (Number.isFinite(envTtl) && envTtl > 0 ? envTtl : DEFAULT_SESSION_TTL_MS);
    // P0-4 (FIND-10): allow an EVOKORE_MAX_SESSIONS override so several
    // frontends sharing one HTTP instance don't evict each other mid-work.
    const envMax = Number(process.env.EVOKORE_MAX_SESSIONS);
    this.maxSessions = options?.maxSessions
      ?? (Number.isFinite(envMax) && envMax > 0 ? Math.floor(envMax) : DEFAULT_MAX_SESSIONS);
    this.store = options?.store ?? new MemorySessionStore();
    assertAtomicSessionStore(this.store);
  }

  /**
   * Get the configured session store instance.
   */
  getStore(): SessionStore {
    return this.store;
  }

  /**
   * Resolve the sessions directory for a given tenant.
   *
   * When `EVOKORE_TENANT_SCOPING` is unset or `tenantId` is missing, returns
   * the legacy flat `{EVOKORE_HOME}/sessions` path, keeping single-operator
   * deployments bit-for-bit identical to pre-tenant behavior. When scoping
   * is enabled, returns `{EVOKORE_HOME}/tenants/{sanitized-tenantId}/sessions`.
   */
  resolveTenantSessionDir(tenantId?: string): string {
    return resolveTenantSessionDir(tenantId);
  }

  /**
   * Create a new isolated session.
   * If a session with the given ID already exists, it is replaced.
   * When at capacity, the least-recently-accessed session is evicted (LRU).
   */
  createSession(sessionId: string, role?: string | null, tenantId?: string): SessionState {
    if (this.isSessionClosing(sessionId)) throw new Error("Session is closing");
    // If this session already exists, the set-below will replace it, no eviction needed.
    if (!this.sessions.has(sessionId)) {
      this.evictIfAtCapacity();
    }

    const now = Date.now();
    const state: SessionState = {
      sessionId,
      generation: crypto.randomUUID(),
      revision: 0,
      createdAt: now,
      lastAccessedAt: now,
      activatedTools: new Set(),
      role: role ?? null,
      rateLimitCounters: new Map(),
      metadata: new Map(),
      tenantId: tenantId ?? undefined,
    };
    this.sessions.set(sessionId, state);
    this.unpersistedStates.add(state);
    this.rememberSessionVersion(state);
    this.roleCache.set(sessionId, role ?? null);

    // Fire-and-forget persist to store (errors logged but not thrown)
    this.queueSessionWrite(sessionId, () => this.writeSessionState(sessionId, state)).catch(() => {
      // Store persistence is best-effort for the synchronous createSession path
    });

    return state;
  }

  /**
   * If we are at or above maxSessions, evict expired sessions first,
   * then evict the least-recently-accessed session to make room.
   *
   * LRU drops only the in-memory Map entry (and leaves the store + roleCache
   * intact) so a still-live HTTP transport can rehydrate role for RBAC via
   * getCachedRole / loadSession without elevating to flat permissions.
   */
  private evictIfAtCapacity(): void {
    if (this.sessions.size < this.maxSessions) {
      return;
    }

    // First pass: remove expired sessions
    this.cleanExpired();

    if (this.sessions.size < this.maxSessions) {
      return;
    }

    // O(1) LRU eviction: the first entry in the Map is the oldest (least recently accessed)
    const oldestEntry = this.sessions.entries().next();
    if (!oldestEntry.done) {
      const [oldestId, oldestState] = oldestEntry.value;
      // Keep roleCache + store so live transports do not lose their role.
      this.roleCache.set(oldestId, oldestState.role ?? null);
      // Save the evicted snapshot before releasing memory; shutdown must not
      // silently substitute an older backend record for unsaved state.
      if (!this.isSessionClosing(oldestId)) {
        this.failedEvictionStates.set(oldestId, oldestState);
        const saved = this.queueSessionWrite(oldestId, async () => {
          await this.writeSessionState(oldestId, oldestState);
          if (this.failedEvictionStates.get(oldestId) === oldestState) this.failedEvictionStates.delete(oldestId);
        });
        this.evictionWrites.set(oldestId, saved);
        void saved.catch(() => {});
      }
      this.sessions.delete(oldestId);
      // Soft-evict: do not store.delete — loadSession can rehydrate full state.
    }
  }

  /**
   * Role remembered for a sessionId, including after LRU memory eviction.
   * Returns undefined only when the session was never created here.
   */
  getCachedRole(sessionId: string): string | null | undefined {
    if (this.isSessionClosing(sessionId)) return undefined;
    if (this.roleCache.has(sessionId)) {
      return this.roleCache.get(sessionId);
    }
    const live = this.sessions.get(sessionId);
    if (live) return live.role ?? null;
    return undefined;
  }

  /**
   * Get the configured max sessions limit.
   */
  getMaxSessions(): number {
    return this.maxSessions;
  }

  /**
   * Retrieve a session by ID.
   * Returns null if the session does not exist or has expired.
   * Touching the session updates its lastAccessedAt timestamp.
   */
  getSession(sessionId: string): SessionState | null {
    const state = this.sessions.get(sessionId);
    return state ? this.getSessionForTenant(sessionId, state.tenantId) : null;
  }

  /** Retrieve a session only when its authenticated tenant owns it. */
  getSessionForTenant(sessionId: string, tenantId?: string): SessionState | null {
    if (this.isSessionClosing(sessionId)) return null;
    const state = this.sessions.get(sessionId);
    if (!state) {
      return null;
    }

    if (state.tenantId !== tenantId) return null;

    if (this.isExpired(state)) {
      this.sessions.delete(sessionId);
      this.roleCache.delete(sessionId);
      this.pendingRoleWrites.delete(sessionId);
      this.destroySessionDurably(sessionId).catch(() => {});
      return null;
    }

    // Update timestamp and re-insert to maintain LRU order (Map tail = most recent)
    state.lastAccessedAt = Date.now();
    this.sessions.delete(sessionId);
    this.sessions.set(sessionId, state);
    return state;
  }

  /**
   * Check whether a non-expired session exists for the given ID.
   * Unlike getSession(), this does NOT update lastAccessedAt,
   * making it safe for use in cleanup/audit paths that should not
   * inadvertently extend session lifetimes.
   */
  hasSession(sessionId: string): boolean {
    if (this.isSessionClosing(sessionId)) return false;
    const state = this.sessions.get(sessionId);
    if (!state) {
      return false;
    }

    if (this.isExpired(state)) {
      this.sessions.delete(sessionId);
      this.roleCache.delete(sessionId);
      this.pendingRoleWrites.delete(sessionId);
      this.destroySessionDurably(sessionId).catch(() => {});
      return false;
    }

    return true;
  }

  /** Soft eviction alone does not make a live HTTP transport orphaned. */
  hasTrackedSession(sessionId: string): boolean {
    if (this.expiryChecks.has(sessionId)) return true;
    if (this.sessions.has(sessionId)) return this.hasSession(sessionId);
    const known = this.durableVersions.get(sessionId);
    return !this.isSessionClosing(sessionId) && !!known && Date.now() - known.lastAccessedAt <= this.ttlMs;
  }

  private async expireEvictedSession(sessionId: string, lease: SessionLease): Promise<void> {
    if (!this.lifecycle.isActive(lease) || this.sessions.has(sessionId)) return;
    const expected = this.durableVersions.get(sessionId);
    if (!expected) return;
    const pending = lease.pending;
    const stored = await this.readStoredSession(sessionId, expected.tenantId ?? null);
    if (!this.lifecycle.isActive(lease) || lease.pending !== pending || this.sessions.has(sessionId)) return;
    if (!stored || stored.generation !== expected.generation || stored.tenantId !== expected.tenantId) {
      this.invalidateLocalSession(lease);
      return;
    }
    // Another node may have refreshed this session since our soft eviction.
    // Only an expired current record is eligible for conditional deletion.
    if (!this.isExpired(stored)) {
      this.rememberSessionVersion(stored);
      this.roleCache.set(sessionId, stored.role ?? null);
      return;
    }
    const store = this.store;
    assertAtomicSessionStore(store);
    if (await store.deleteIfCurrent(sessionId, {generation:stored.generation!,revision:stored.revision!,tenantId:stored.tenantId})) {
      this.invalidateLocalSession(lease);
    }
  }

  /**
   * Validate a session before HTTP dispatch.
   *
   * The result distinguishes an expired/missing session from an ownership
   * mismatch so HttpServer can close stale resources without allowing one
   * tenant to close another tenant's live transport. Passing a tenant ID
   * (or null for the default/non-tenant caller) enforces ownership; omitting
   * the argument preserves the internal restore API's unconstrained behavior.
   * A successful validation refreshes the in-memory TTL and LRU position.
   * Periodic persistence remains responsible for carrying that refresh across
   * process restarts.
   */
  async validateSessionAccess(
    sessionId: string,
    tenantId?: string | null,
    allowClosing = false,
  ): Promise<"active" | "expired" | "missing" | "owner-mismatch"> {
    if (this.isSessionClosing(sessionId) && !allowClosing) return "missing";
    let state = this.sessions.get(sessionId);
    if (state) {
      if (!this.isTenantOwner(state, tenantId)) return "owner-mismatch";
      const lease = this.lifecycle.get(sessionId);
      if (lease?.phase === "active") {
        await lease.pending.catch(() => {});
        if (!this.lifecycle.isActive(lease)) return "missing";
        // A failed write leaves local intent for retry, not authority for
        // dispatch. Commit that intent before treating the cache as current.
        if (this.ambiguousWrites.has(state) || this.pendingRoleWrites.has(sessionId)) {
          const roleEpoch = this.pendingRoleWrites.get(sessionId);
          await this.persistSession(sessionId);
          if (roleEpoch !== undefined && this.pendingRoleWrites.get(sessionId) === roleEpoch) this.pendingRoleWrites.delete(sessionId);
        }
        const pending = lease.pending;
        await pending.catch(() => {});
        if (!this.lifecycle.isActive(lease)) return "missing";
        if (lease.pending !== pending) throw new SessionStoreUnavailableError();
        const revision = state.revision;
        const stored = await this.readStoredSession(sessionId, tenantId);
        if (!this.lifecycle.isActive(lease)) return "missing";
        // A concurrent local write makes this read unsuitable for refreshing
        // authorization. Fail closed and let the caller retry.
        if (state.revision !== revision || lease.pending !== pending) throw new SessionStoreUnavailableError();
        if (!stored || stored.generation !== state.generation || stored.tenantId !== state.tenantId) {
          this.invalidateLocalSession(lease);
          return "missing";
        }
        if (stored.revision! < state.revision!) throw new SessionStoreUnavailableError();
        if (stored.revision !== state.revision) {
          state = stored;
          this.rememberSessionVersion(state);
          this.roleCache.set(sessionId, state.role ?? null);
          this.pendingRoleWrites.delete(sessionId);
        }
      }
      if (this.isExpired(state)) {
        this.sessions.delete(sessionId);
        this.roleCache.delete(sessionId);
        this.pendingRoleWrites.delete(sessionId);
        await this.destroySessionDurably(sessionId).catch(() => {});
        return "expired";
      }
      state.lastAccessedAt = Date.now();
      this.sessions.delete(sessionId);
      this.sessions.set(sessionId, state);
      return "active";
    }

    const read = this.lifecycle.captureRead(sessionId);
    const lease = read.lease;
    try {
    const knownOwner = this.durableVersions.get(sessionId);
    if (knownOwner && tenantId !== undefined && knownOwner.tenantId !== (tenantId ?? undefined)) return "owner-mismatch";
    // Soft eviction retains a generation and may still have an accepted save
    // queued. Do not restore over that write or adopt a peer replacement.
    const pending = lease.pending;
    if (allowClosing && lease.phase === "closing") await pending.catch(() => {});
    else await pending;
    if (lease.pending !== pending) throw new SessionStoreUnavailableError();
    const expected = this.durableVersions.get(sessionId);
    const stored = await this.readStoredSession(sessionId, tenantId);
    if (lease && (this.lifecycle.get(sessionId) !== lease || lease.phase === "deleted" || (!allowClosing && lease.phase !== "active"))) return "missing";
    if (this.isSessionClosing(sessionId) && !allowClosing) return "missing";
    if (lease.pending !== pending) throw new SessionStoreUnavailableError();
    if (expected && (!stored || stored.generation !== expected.generation || stored.tenantId !== expected.tenantId)) {
      this.invalidateLocalSession(lease);
      return "missing";
    }
    if (!stored) {
      return "missing";
    }
    if (!this.isTenantOwner(stored, tenantId)) return "owner-mismatch";
    if (this.isExpired(stored)) {
      this.rememberSessionVersion(stored);
      await this.destroySessionDurably(sessionId).catch(() => {});
      this.roleCache.delete(sessionId);
      this.pendingRoleWrites.delete(sessionId);
      return "expired";
    }

    stored.lastAccessedAt = Date.now();
    read.retain();
    this.rememberSessionVersion(stored);
    this.sessions.set(sessionId, stored);
    this.roleCache.set(sessionId, stored.role ?? null);
    return "active";
    } finally { read.release(); }
  }

  /**
   * Backward-compatible boolean form of validateSessionAccess().
   * Successful checks refresh the active session TTL; cleanup callers should
   * use hasSession(), which intentionally does not touch lastAccessedAt.
   */
  async hasActiveSession(sessionId: string, tenantId?: string | null): Promise<boolean> {
    const result = await this.validateSessionAccess(sessionId, tenantId);
    return result === "active";
  }

  /**
   * Destroy a session, removing all its state.
   * Returns true if the session existed and was removed.
   */
  destroySession(sessionId: string, guard?: {isCurrent:()=>boolean}): boolean {
    if (guard && !guard.isCurrent()) return false;
    const existed = this.sessions.has(sessionId) || this.roleCache.has(sessionId);
    void this.destroySessionDurably(sessionId, guard).catch(() => {});
    // Preserve the synchronous legacy API; HTTP uses the awaited API above.
    this.sessions.delete(sessionId);
    this.roleCache.delete(sessionId);
    this.pendingRoleWrites.delete(sessionId);
    return existed;
  }

  /**
   * List all active (non-expired) session IDs.
   * Expired sessions encountered during listing are removed.
   */
  listSessions(): string[] {
    const now = Date.now();
    const active: string[] = [];

    for (const [sessionId, state] of this.sessions.entries()) {
      if (this.isExpired(state, now)) {
        this.sessions.delete(sessionId);
        this.roleCache.delete(sessionId);
        this.pendingRoleWrites.delete(sessionId);
        this.destroySessionDurably(sessionId).catch(() => {});
      } else {
        active.push(sessionId);
      }
    }

    return active;
  }

  /**
   * Remove all expired sessions.
   * Returns the number of cached removals and queued soft-eviction checks.
   */
  cleanExpired(): number {
    const now = Date.now();
    let removed = 0;

    for (const [sessionId, state] of this.sessions.entries()) {
      if (this.isExpired(state, now)) {
        this.sessions.delete(sessionId);
        this.roleCache.delete(sessionId);
        this.pendingRoleWrites.delete(sessionId);
        this.destroySessionDurably(sessionId).catch(() => {});
        removed++;
      }
    }

    for (const [sessionId, known] of this.durableVersions) {
      if (this.sessions.has(sessionId) || this.isSessionClosing(sessionId) || this.expiryChecks.has(sessionId) || now - known.lastAccessedAt <= this.ttlMs) continue;
      const lease = this.lifecycle.get(sessionId);
      if (!lease || !this.lifecycle.isActive(lease)) continue;
      const attempt = this.queueSessionWrite(sessionId, () => this.expireEvictedSession(sessionId, lease));
      this.expiryChecks.set(sessionId, attempt);
      void attempt.catch(() => {}).finally(() => {
        if (this.expiryChecks.get(sessionId) === attempt) this.expiryChecks.delete(sessionId);
      });
      removed++;
    }

    return removed;
  }

  /**
   * Persist the current state of a session to the backing store.
   * Call this after modifying session state to ensure it is durably stored.
   * Rejects if the session does not exist in-memory.
   */
  async persistSessionForShutdown(sessionId: string): Promise<void> {
    if (this.sessions.has(sessionId)) return this.persistSession(sessionId);
    if (this.isSessionClosing(sessionId) || !this.roleCache.has(sessionId)) throw new Error("Session not found");
    // A clean soft eviction is already durable. A failed eviction remains a
    // failure, even if the backend still contains an older session version.
    const eviction = this.evictionWrites.get(sessionId);
    try { await eviction; }
    catch (error) {
      const state = this.failedEvictionStates.get(sessionId);
      if (!state || !await this.recoverCommittedSessionWrite(state)) throw error;
      if (this.evictionWrites.get(sessionId) === eviction) {
        this.evictionWrites.set(sessionId, Promise.resolve());
        this.failedEvictionStates.delete(sessionId);
      }
    }
    const stored = await this.readStoreState(sessionId, this.durableVersions.get(sessionId)?.tenantId);
    if (!stored || this.isSessionClosing(sessionId)) throw new Error("Session not found");
  }

  async persistSession(sessionId: string): Promise<void> {
    if (this.isSessionClosing(sessionId)) throw new Error("Session is closing");
    const state = this.sessions.get(sessionId);
    if (!state) throw new Error("Session not found");
    await this.queueSessionWrite(sessionId, () => this.writeSessionState(sessionId, state));
  }

  /**
   * Update the RBAC role on an existing session.
   *
   * Returns true if the session exists (including as a no-op when the role is
   * unchanged), false if the session is missing or expired. A no-op (role
   * already matches) skips the audit write to avoid per-request spam when a
   * JWT with a stable role claim arrives on every request.
   *
   * Role writes must be acknowledged by the backing store. A failed write
   * leaves the in-memory role applied and marks it for retry; success is not
   * reported until the write succeeds.
   */
  async setSessionRole(sessionId: string, role: string | null): Promise<boolean> {
    if (this.isSessionClosing(sessionId)) return false;
    let state = this.sessions.get(sessionId);

    // Soft-evicted (LRU) but still role-cached: rehydrate from store so JWT
    // demotion/elevation still works on live HTTP transports (R2 H-R2-02).
    if ((!state || this.isExpired(state)) && this.roleCache.has(sessionId)) {
      const read = this.lifecycle.captureRead(sessionId);
      const lease = read.lease;
      try {
      const fromStore = await this.readSessionForCurrentLease(sessionId, lease);
      if ((lease && !this.lifecycle.isActive(lease)) || this.isSessionClosing(sessionId)) return false;
      if (fromStore) {
        state = fromStore;
        this.rememberSessionVersion(fromStore);
      }
      if (fromStore && !this.isExpired(fromStore)) {
        fromStore.lastAccessedAt = Date.now();
        read.retain();
        this.rememberSessionVersion(fromStore);
        this.sessions.set(sessionId, fromStore);
        state = fromStore;
      }
      } finally { read.release(); }
    }

    if (!state || this.isExpired(state)) {
      // Do not poison roleCache for true missing/expired sessions (R1 H-R2).
      if (state && this.isExpired(state)) {
        this.sessions.delete(sessionId);
        this.roleCache.delete(sessionId);
        this.pendingRoleWrites.delete(sessionId);
        this.destroySessionDurably(sessionId).catch(() => {});
      }
      // A cached role is not a durable session record. Do not acknowledge a
      // role update when its backing session genuinely no longer exists.
      return false;
    }

    const previousRole = state.role;
    if (previousRole === role) {
      // No-op: avoid audit-log noise for per-request JWT refresh.
      this.roleCache.set(sessionId, role);
      const pending = this.pendingRoleWrites.get(sessionId);
      if (pending !== undefined) {
        await this.persistSession(sessionId);
        if (this.pendingRoleWrites.get(sessionId) === pending) this.pendingRoleWrites.delete(sessionId);
      }
      return true;
    }

    const writeEpoch = ++this.roleWriteEpoch;
    this.pendingRoleWrites.set(sessionId, writeEpoch);
    state.role = role;
    this.roleCache.set(sessionId, role);
    state.lastAccessedAt = Date.now();

    // Re-insert to keep LRU ordering coherent (Map tail = most recent).
    this.sessions.delete(sessionId);
    this.sessions.set(sessionId, state);

    await this.persistSession(sessionId);
    if (this.pendingRoleWrites.get(sessionId) === writeEpoch) this.pendingRoleWrites.delete(sessionId);

    AuditLog.getInstance().log("config_change", "success", {
      sessionId,
      metadata: { action: "set_session_role", previousRole, newRole: role },
    });

    return true;
  }

  /**
   * Load a session from the backing store into the in-memory cache.
   * Returns null if the session is not found in the store, has expired, or
   * fails an explicitly requested tenant-owner check. Omitting tenantId keeps
   * this internal restore API unconstrained; pass null for the default
   * non-tenant caller or a string for a specific tenant.
   */
  async loadSession(sessionId: string, tenantId?: string | null): Promise<SessionState | null> {
    if (this.isSessionClosing(sessionId)) return null;
    const read = this.lifecycle.captureRead(sessionId);
    const lease = read.lease;
    try {
    const state = await this.readSessionForCurrentLease(sessionId, lease, tenantId);
    if ((lease && !this.lifecycle.isActive(lease)) || this.isSessionClosing(sessionId) || !state) return null;
    // Owner enforcement: undefined tenantId keeps the existence-only contract
    // (hasActiveSession), any provided tenant must own the persisted state.
    if (!this.isTenantOwner(state, tenantId)) return null;
    if (this.isExpired(state)) {
      this.rememberSessionVersion(state);
      await this.destroySessionDurably(sessionId);
      this.roleCache.delete(sessionId);
      this.pendingRoleWrites.delete(sessionId);
      return null;
    }
    state.lastAccessedAt = Date.now();
    read.retain();
    this.sessions.set(sessionId, state);
    this.rememberSessionVersion(state);
    this.roleCache.set(sessionId, state.role ?? null);
    return state;
    } finally { read.release(); }
  }

  /** Rehydrate a session only when its persisted owner matches the caller. */
  async loadSessionForTenant(sessionId: string, tenantId?: string): Promise<SessionState | null> {
    if (this.isSessionClosing(sessionId)) return null;
    const read = this.lifecycle.captureRead(sessionId);
    const lease = read.lease;
    try {
    const state = await this.readSessionForCurrentLease(sessionId, lease, tenantId ?? null);
    if ((lease && !this.lifecycle.isActive(lease)) || this.isSessionClosing(sessionId) || !state) return null;

    if (state.tenantId !== tenantId) return null;

    if (this.isExpired(state)) {
      this.rememberSessionVersion(state);
      await this.destroySessionDurably(sessionId);
      this.roleCache.delete(sessionId);
      this.pendingRoleWrites.delete(sessionId);
      return null;
    }
    if (!this.isTenantOwner(state, tenantId)) {
      return null;
    }

    state.lastAccessedAt = Date.now();
    read.retain();
    this.sessions.set(sessionId, state);
    this.rememberSessionVersion(state);
    this.roleCache.set(sessionId, state.role ?? null);
    return state;
    } finally { read.release(); }
  }

  /**
   * Explicit null requires a tenant-less session; strings identify exact owners.
   * Omitted tenantId means that the caller is an internal restore path and
   * no owner check is requested.
   */
  private isTenantOwner(state: SessionState, tenantId?: string | null): boolean {
    if (tenantId === undefined) return true;
    return state.tenantId === (tenantId ?? undefined);
  }

  /**
   * Get the configured TTL in milliseconds.
   */
  getTtlMs(): number {
    return this.ttlMs;
  }

  /**
   * Get the total number of sessions (including potentially expired ones
   * that have not yet been cleaned). Use listSessions() for an accurate
   * count of active sessions.
   */
  get size(): number {
    return this.sessions.size;
  }

  private isExpired(state: SessionState, now = Date.now()): boolean {
    return (now - state.lastAccessedAt) > this.ttlMs;
  }
}
// @AI:NAV[END:class-sessionisolation]
