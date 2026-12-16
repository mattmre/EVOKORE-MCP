import fs from "fs/promises";
import fsSync from "fs";
import path from "path";
import os from "os";
import yaml from "yaml";

import crypto from "crypto";
import { AuditLog } from "./AuditLog";
import { resolveEvokoreHome } from "./evokoreHome";
import { isLegitimatelyMissingStateFile } from "./stateFileStatus";
import { atomicReplaceSync, readFileRetry, readFileRetrySync } from "./atomicReplace";
import { mkdirPrivateSync } from "./privateStorage";

type HitlStateLockHandle = {
  path: string;
  owner: { pid: number; nonce: string; startedAt: number; operation: string; processStart: string | null };
  release(): boolean;
};
type HitlStateLockModule = {
  tryAcquire(stateDir: string, operation?: string): HitlStateLockHandle | null;
  /** Holder pid/liveness/start/nonce + the manual `--break-lock <nonce>` command (owner decision X2: never auto-taken). */
  describeBusy(stateDir: string): string;
};
// Keep the runtime helper outside dist so scripts/dashboard.js and the packed
// dist/SecurityManager.js resolve one canonical lock implementation.
const hitlStateLock = require("../scripts/hitl-state-lock") as HitlStateLockModule;

const PERMISSIONS_FILE = path.resolve(__dirname, "../permissions.yml");
const PROCESS_WRITER_ID = crypto.randomBytes(16).toString("hex");

function evokoreStateDir(): string {
  return resolveEvokoreHome();
}
function pendingApprovalsPath(): string {
  return path.join(evokoreStateDir(), "pending-approvals.json");
}
/** Private full-token store for MCP restart rehydration (not for dashboard UI). */
function pendingTokensFullPath(): string {
  return path.join(evokoreStateDir(), "pending-tokens-full.json");
}
function deniedTokensPath(): string {
  return path.join(evokoreStateDir(), "denied-tokens.json");
}
/** File-based operator acknowledgements for strict HITL dashboard approval. */
function approvedTokensPath(): string {
  return path.join(evokoreStateDir(), "approved-tokens.json");
}

function atomicWriteJson(file: string, value: unknown): void {
  const dir = path.dirname(file);
  mkdirPrivateSync(dir);
  atomicReplaceSync(file, JSON.stringify(value, null, 2), { mode: 0o600, beforeRename: tmp => fsSync.chmodSync(tmp, 0o600) });
}

type PendingTokenMeta = {
  toolName: string;
  argsHash: string;
  expiresAt: number;
  approvedAt?: number;
};

type PermissionLevel = "allow" | "require_approval" | "deny";

export interface ToolApprovalHints {
  destructiveHint?: boolean;
  openWorldHint?: boolean;
  readOnlyHint?: boolean;
  /** Exact tool name listed under RULES.md Require-Approval. */
  listedForApproval?: boolean;
}

type DeniedTokenEntry = {
  token: string;
  deniedAt: number;
  /** Missing only on legacy records; retain those tombstones conservatively. */
  expiresAt?: number;
};

type DeniedTokenState =
  | { available: true; entries: DeniedTokenEntry[] }
  | { available: false };

function isPermissionLevel(value: unknown): value is PermissionLevel {
  return value === "allow" || value === "require_approval" || value === "deny";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDeniedTokenEntry(value: unknown): value is DeniedTokenEntry {
  if (!isPlainObject(value)
    || typeof value.token !== "string"
    || !/^[0-9a-f]{32}$/i.test(value.token)
    || typeof value.deniedAt !== "number"
    || !Number.isFinite(value.deniedAt)) return false;
  return value.expiresAt === undefined
    || (typeof value.expiresAt === "number" && Number.isFinite(value.expiresAt));
}

function readDeniedTokenStateFromDisk(): DeniedTokenState {
  let content: string;
  try {
    content = readFileRetrySync(deniedTokensPath(), "utf8"); // win32: a transient EPERM/EBUSY must not read as "state unavailable"
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT"
      && isLegitimatelyMissingStateFile(deniedTokensPath())) {
      return { available: true, entries: [] };
    }
    return { available: false };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return { available: false };
  }
  if (!Array.isArray(parsed) || !parsed.every(isDeniedTokenEntry)) {
    return { available: false };
  }
  return { available: true, entries: parsed };
}

function isFullPendingTokenState(value: unknown): value is Array<PendingTokenMeta & { token: string }> {
  if (!Array.isArray(value)) return false;
  const identities = new Set<string>();
  return value.every((entry) => {
    if (!isPlainObject(entry)
      || typeof entry.token !== "string" || !/^[0-9a-f]{32}$/.test(entry.token)
      || typeof entry.toolName !== "string" || typeof entry.argsHash !== "string"
      || typeof entry.expiresAt !== "number" || !Number.isFinite(entry.expiresAt)
      || (entry.approvedAt !== undefined
        && (typeof entry.approvedAt !== "number" || !Number.isFinite(entry.approvedAt)))) return false;
    const identity = entry.token.toLowerCase();
    if (identities.has(identity)) return false;
    identities.add(identity);
    return true;
  });
}

function readFullPendingTokenEntries(): Array<Record<string, unknown>> {
  let rawText: string;
  const file = pendingTokensFullPath();
  try {
    rawText = readFileRetrySync(file, "utf8");
  } catch (error) {
    // Windows reports ENOENT for a child beneath a regular file: that is an unusable path, not empty state.
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT" && isLegitimatelyMissingStateFile(file)) return [];
    throw error;
  }
  const parsed: unknown = JSON.parse(rawText);
  if (!isFullPendingTokenState(parsed)) {
    throw new Error("HITL full-token state is unavailable");
  }
  return parsed;
}

function deniedEntriesInclude(token: string, entries: DeniedTokenEntry[]): boolean {
  const tokenBuf = Buffer.from(token.toLowerCase(), "utf8");
  return entries.some((entry) => {
    const entryBuf = Buffer.from(entry.token.toLowerCase(), "utf8");
    return tokenBuf.length === entryBuf.length && crypto.timingSafeEqual(tokenBuf, entryBuf);
  });
}

export interface RoleDefinition {
  description: string;
  default_permission: PermissionLevel;
  overrides?: Record<string, PermissionLevel>;
}

export interface ApprovalEvent {
  type: "approval_requested" | "approval_acknowledged" | "approval_granted" | "approval_denied";
  data: unknown;
}

export class SecurityManager {
  private rules: Record<string, string> = {};
  private roles: Map<string, RoleDefinition> = new Map();
  private activeRole: string | null = null;
  /** Authorization must fail closed when the shipped policy cannot load. */
  private permissionsLoadFailed = false;
  /** Set after a load attempt so a later check does not read the policy file again. */
  private permissionsLoaded = false;
  /** Configured role matched no defined role. Checks without a known explicit role deny. */
  private configuredRoleUnknown = false;
  private pendingTokens: Map<string, PendingTokenMeta> = new Map();
  private static readonly TOKEN_TTL_MS = 5 * 60 * 1000;
  private static readonly MAX_PENDING_TOKENS = 200;
  private static readonly TOKEN_RE = /^[0-9a-f]{32}$/;
  private approvalCallback?: (event: ApprovalEvent) => void;
  /** True after first disk rehydrate attempt (constructor / loadPermissions / generate). */
  private fullTokensLoaded: boolean = false;
  /**
   * Set when pending-tokens-full.json existed but could not be parsed as an
   * valid unique-token array. Later persist must not clobber dest; it copies dest to
   * pending-tokens-full.json.bak (once) and refuses the overwrite.
   */
  private fullTokensLoadError: boolean = false;
  private lastWriterWarning = "";

  constructor() {
    // Every operation refreshes authoritative state while holding the same
    // lock used by other MCP processes and the dashboard.
    this.loadFullPendingTokens();
  }

  private withStateLock<T>(
    operation: string,
    callback: () => T,
  ): { acquired: false } | { acquired: true; value: T } {
    let lock: HitlStateLockHandle | null;
    try {
      lock = hitlStateLock.tryAcquire(evokoreStateDir(), operation);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code || "io-error";
      console.error(`[EVOKORE] HITL state lock unavailable (${operation}): ${code}`);
      return { acquired: false };
    }
    if (!lock) {
      console.error(`[EVOKORE] HITL state lock unavailable (${operation}): busy\n${hitlStateLock.describeBusy(evokoreStateDir())}`);
      return { acquired: false };
    }

    let value!: T;
    let callbackError: unknown;
    let callbackThrew = false;
    try {
      this.detectConcurrentWriters();
      if (operation !== "load-pending-tokens") this.loadFullPendingTokensUnlocked();
      value = callback();
    } catch (error) {
      callbackError = error;
      callbackThrew = true;
    }
    const released = lock.release();
    if (callbackThrew) throw callbackError;
    if (!released) {
      console.error(`[EVOKORE] HITL state lock unavailable (${operation}): owner-check-failed`);
      return { acquired: false };
    }
    return { acquired: true, value };
  }

  /** Diagnostic only: failure here must not replace the token transaction. */
  private detectConcurrentWriters(): void {
    try {
      const file = path.join(evokoreStateDir(), ".hitl-writers.json");
      let rows: Array<{ pid: number; writerId: string }> = [];
      try {
        const value: unknown = JSON.parse(readFileRetrySync(file, "utf8"));
        if (!Array.isArray(value) || !value.every((row) => isPlainObject(row)
          && Number.isSafeInteger(row.pid) && Number(row.pid) > 0 && Number(row.pid) <= 0x7fffffff
          && typeof row.writerId === "string" && /^[0-9a-f]{32}$/.test(row.writerId))) {
          throw new Error("Invalid writer registry");
        }
        rows = value;
      } catch (error) {
        // Only a registry that is legitimately absent starts empty; ENOENT from an unusable path is a failure (the outer catch reports it).
        if (!((error as NodeJS.ErrnoException).code === "ENOENT" && isLegitimatelyMissingStateFile(file))) throw error;
      }
      const live = rows.filter((row) => {
        if (row.pid === process.pid) return false;
        try { process.kill(row.pid, 0); return true; }
        catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
      });
      live.push({ pid: process.pid, writerId: PROCESS_WRITER_ID });
      if (JSON.stringify(rows) !== JSON.stringify(live)) atomicWriteJson(file, live);
      const signature = `${file}:${live.map((row) => row.writerId).sort().join(",")}`;
      if (live.length > 1 && signature !== this.lastWriterWarning) {
        console.error(`[EVOKORE] HITL multiple live MCP writers share this state directory (${live.length}); token operations are coordinated by the shared state lock. Use separate EVOKORE_HOME directories for independent hosts.`);
        this.lastWriterWarning = signature;
      }
    } catch {
      console.error("[EVOKORE] HITL writer detection unavailable; token operations still require the shared state lock.");
    }
  }

  async loadPermissions() {
    // Ensure tokens are loaded even if constructed before env EVOKORE_HOME set in tests.
    this.loadFullPendingTokens();
    let content: string;
    try {
      content = await readFileRetry(this.permissionsFilePath(), "utf-8");
    } catch {
      this.failPermissionsLoad();
      return;
    }
    this.applyPermissionsDocument(content);
  }

  private permissionsFilePath(): string {
    const override = process.env.EVOKORE_PERMISSIONS_FILE;
    if (typeof override === "string" && override.trim().length > 0) {
      return path.resolve(override.trim());
    }
    return PERMISSIONS_FILE;
  }

  /**
   * `new SecurityManager().checkPermission(...)` does not call loadPermissions().
   * Read the shipped policy on that first check. Assigning rules or roles
   * before the check keeps the in-memory policy. The constructor itself still
   * leaves rules empty and the active role null.
   */
  private ensureConfiguredRolePolicy(): void {
    if (this.permissionsLoaded || this.permissionsLoadFailed) return;
    if (this.roles.size > 0 || Object.keys(this.rules).length > 0) return;
    let content: string;
    try {
      content = readFileRetrySync(this.permissionsFilePath(), "utf-8");
    } catch {
      this.failPermissionsLoad();
      return;
    }
    this.applyPermissionsDocument(content);
  }

  private failPermissionsLoad(): void {
    this.rules = {};
    this.roles.clear();
    this.activeRole = null;
    this.configuredRoleUnknown = false;
    this.permissionsLoadFailed = true;
    this.permissionsLoaded = true;
    console.error("[EVOKORE] permissions.yml could not be loaded. Denying native, builtin, plugin, and proxied tools until a valid policy is available.");
  }

  private applyPermissionsDocument(content: string): void {
    try {
      const config: unknown = yaml.parse(content);
      if (!isPlainObject(config)) {
        throw new Error("permissions document is empty or not a mapping");
      }

      const rawRules = config.rules;
      if (!isPlainObject(rawRules)) {
        throw new Error("permissions rules must be a non-empty mapping");
      }

      const nextRules: Record<string, PermissionLevel> = {};
      for (const [tool, level] of Object.entries(rawRules)) {
        if (!isPermissionLevel(level)) {
          throw new Error(`invalid permission value for '${tool}'`);
        }
        nextRules[tool] = level;
      }
      if (Object.keys(nextRules).length === 0) {
        throw new Error("permissions rules mapping is empty");
      }

      const nextRoles = new Map<string, RoleDefinition>();
      if (config.roles != null) {
        if (!isPlainObject(config.roles)) {
          throw new Error("permissions roles must be a mapping");
        }
        for (const [name, def] of Object.entries(config.roles)) {
          if (!isPlainObject(def) || !isPermissionLevel(def.default_permission)) {
            throw new Error(`invalid role definition '${name}'`);
          }
          let overrides: Record<string, PermissionLevel> | undefined;
          if (def.overrides != null) {
            if (!isPlainObject(def.overrides)) {
              throw new Error(`invalid overrides for role '${name}'`);
            }
            overrides = {};
            for (const [tool, level] of Object.entries(def.overrides)) {
              if (!isPermissionLevel(level)) {
                throw new Error(`invalid override for role '${name}' tool '${tool}'`);
              }
              overrides[tool] = level;
            }
          }
          nextRoles.set(name, {
            description: typeof def.description === "string" ? def.description : "",
            default_permission: def.default_permission,
            ...(overrides ? { overrides } : {}),
          });
        }
      }

      const resolved = this.resolveConfiguredRole(nextRoles, config.active_role);
      this.rules = nextRules;
      this.roles = nextRoles;
      this.activeRole = resolved.activeRole;
      this.configuredRoleUnknown = resolved.unknown;
      this.permissionsLoadFailed = false;
      this.permissionsLoaded = true;

      console.error(`[EVOKORE] Loaded ${Object.keys(this.rules).length} security rules.`);
      if (this.roles.size > 0) {
        console.error(`[EVOKORE] Loaded ${this.roles.size} RBAC role(s): ${Array.from(this.roles.keys()).join(", ")}`);
      }
      if (this.activeRole) {
        console.error(`[EVOKORE] Active role: ${this.activeRole}`);
      }
    } catch {
      this.failPermissionsLoad();
    }
  }

  private resolveConfiguredRole(
    roles: Map<string, RoleDefinition>,
    fileRole: unknown,
  ): { activeRole: string | null; unknown: boolean } {
    const fromEnv = process.env.EVOKORE_ROLE;
    const configured = typeof fromEnv === "string" && fromEnv.length > 0 ? fromEnv : fileRole;
    if (typeof configured !== "string" || configured.length === 0) {
      return { activeRole: null, unknown: false };
    }
    const canonical = this.canonicalRoleNameIn(roles, configured);
    if (!canonical) {
      console.error(`[EVOKORE] Warning: active role '${configured}' not found in role definitions. Denying tools until a known role is set.`);
      return { activeRole: null, unknown: true };
    }
    return { activeRole: canonical, unknown: false };
  }

  private canonicalRoleName(name: string): string | null {
    return this.canonicalRoleNameIn(this.roles, name);
  }

  /** Exact role name wins. A case-only match wins when it is unique. */
  private canonicalRoleNameIn(roles: Map<string, RoleDefinition>, name: string): string | null {
    if (roles.has(name)) return name;
    const folded = name.toLowerCase();
    let match: string | null = null;
    for (const key of roles.keys()) {
      if (key.toLowerCase() !== folded) continue;
      if (match !== null) return null;
      match = key;
    }
    return match;
  }

  private flatPermission(toolName: string): PermissionLevel {
    const rule = this.rules[toolName];
    if (!rule) {
      return process.env.EVOKORE_SECURITY_DEFAULT_DENY === "true" ? "deny" : "allow";
    }
    if (rule === "require_approval" || rule === "deny") {
      return rule;
    }
    return "allow";
  }

  private permissionForRole(toolName: string, effectiveRole: string): PermissionLevel {
    if (effectiveRole && this.roles.has(effectiveRole)) {
      const roleDef = this.roles.get(effectiveRole)!;

      // Explicit role overrides win absolutely (developer allow on a read tool
      // stays allow even if flat says require_approval).
      if (roleDef.overrides && toolName in roleDef.overrides) {
        return roleDef.overrides[toolName];
      }

      // No override: combine role default with flat rule as a *ceiling*
      // (more restrictive only). Flat require_approval must never elevate a
      // readonly default of deny (ARCH-AEP H1).
      const flatRule = this.rules[toolName];
      if (flatRule === "allow" || flatRule === "require_approval" || flatRule === "deny") {
        return this.moreRestrictive(roleDef.default_permission, flatRule);
      }

      return roleDef.default_permission;
    }
    return "deny";
  }

  /**
   * Check if a tool call is allowed.
   *
   * When a role is active, the resolution order is:
   *   1. Role-specific overrides for this tool
   *   2. Role default_permission
   *   3. Flat per-tool rules applied only when **stricter** than the role
   *      result (deny > require_approval > allow). Flat rules must never
   *      *elevate* a role's deny/default into a weaker permission (F-16 /
   *      ARCH-AEP H1 — readonly must stay deny for multi-agent mutators).
   *
   * When no role is active, flat per-tool rules are used directly (original behavior).
   *
   * Returns:
   *  "allow" - Execution proceeds normally.
   *  "require_approval" - The MCP server intercepts and returns an error forcing HITL.
   *  "deny" - Blocked entirely.
   */
  checkPermission(toolName: string, role?: string | null, hints?: ToolApprovalHints): PermissionLevel {
    return this.applyUnlistedApprovalCeiling(toolName, this.permissionForCall(toolName, role), hints);
  }

  private permissionForCall(toolName: string, role?: string | null): PermissionLevel {
    if (this.permissionsLoadFailed) {
      return "deny";
    }
    this.ensureConfiguredRolePolicy();
    if (this.permissionsLoadFailed) {
      return "deny";
    }

    // A null argument is not an explicit role. `role !== undefined` still
    // distinguishes an omitted argument from a value; null falls through with
    // it so a session created with role null uses the configured activeRole.
    const explicitRole = role !== undefined && role !== null ? role : undefined;
    if (explicitRole !== undefined) {
      const canonical = this.canonicalRoleName(explicitRole);
      if (!canonical) return "deny";
      return this.permissionForRole(toolName, canonical);
    }

    if (this.configuredRoleUnknown) return "deny";
    if (this.activeRole) {
      return this.permissionForRole(toolName, this.activeRole);
    }
    return this.flatPermission(toolName);
  }

  /**
   * Unlisted tools with a destructive or open-world annotation, or named in
   * RULES.md Require-Approval, need a human token. An explicit flat rule,
   * including allow, stays as written. readOnlyHint does not gain a token
   * requirement from openWorldHint alone, but never cancels destructiveHint.
   */
  private applyUnlistedApprovalCeiling(
    toolName: string,
    level: PermissionLevel,
    hints?: ToolApprovalHints,
  ): PermissionLevel {
    if (level !== "allow") return level;
    if (Object.prototype.hasOwnProperty.call(this.rules, toolName)) return level;
    if (hints?.listedForApproval) return "require_approval";
    if (hints?.destructiveHint) return "require_approval";
    if (hints?.openWorldHint && !hints?.readOnlyHint) return "require_approval";
    return level;
  }

  /** Rank allow < require_approval < deny; return the stricter of two levels. */
  private moreRestrictive(a: PermissionLevel, b: PermissionLevel): PermissionLevel {
    const rank: Record<PermissionLevel, number> = {
      allow: 0,
      require_approval: 1,
      deny: 2,
    };
    return rank[a] >= rank[b] ? a : b;
  }

  /**
   * Get the currently active role name, or null if no role is active.
   */
  getActiveRole(): string | null {
    return this.activeRole;
  }

  /**
   * Set the active role at runtime.
   * Pass null to deactivate role-based permissions and revert to flat rules.
   *
   * Access control:
   *   - If `callerRole` is provided, only `admin` may change the active role.
   *     Any other caller role produces an audit "denied" entry and returns false.
   *   - If `callerRole` is omitted (internal/bootstrap callers), the call is
   *     allowed — preserves backwards compatibility.
   *
   * Returns true if the role was set successfully, false if unauthorized or
   * the role name is unknown.
   */
  setActiveRole(role: string | null, callerRole?: string | null): boolean {
    const previousRole = this.activeRole;

    // Access gate: if the caller supplied an identity, only admins may mutate.
    if (callerRole !== undefined && callerRole !== null && callerRole !== "admin") {
      AuditLog.getInstance().log("config_change", "denied", {
        actor: callerRole,
        metadata: {
          action: "set_active_role",
          previousRole,
          attemptedRole: role,
          reason: "insufficient_role",
        },
      });
      return false;
    }

    if (role === null) {
      this.activeRole = null;
      this.configuredRoleUnknown = false;
      AuditLog.getInstance().log("config_change", "success", {
        actor: callerRole ?? "system",
        metadata: { action: "set_active_role", previousRole, newRole: null },
      });
      return true;
    }
    const canonical = this.canonicalRoleName(role);
    if (canonical) {
      this.activeRole = canonical;
      this.configuredRoleUnknown = false;
      AuditLog.getInstance().log("config_change", "success", {
        actor: callerRole ?? "system",
        metadata: { action: "set_active_role", previousRole, newRole: canonical },
      });
      return true;
    }
    AuditLog.getInstance().log("config_change", "failure", {
      actor: callerRole ?? "system",
      metadata: { action: "set_active_role", previousRole, attemptedRole: role, reason: "unknown_role" },
    });
    return false;
  }

  /**
   * List all defined roles with their descriptions and active status.
   */
  listRoles(): Array<{ name: string; description: string; isActive: boolean }> {
    return Array.from(this.roles.entries()).map(([name, def]) => ({
      name,
      description: def.description,
      isActive: name === this.activeRole,
    }));
  }

  /**
   * Register a callback that is invoked whenever an approval lifecycle event occurs.
   * This is an in-process hook; HttpServer does not expose approval events over a socket.
   */
  setApprovalCallback(cb: (event: ApprovalEvent) => void): void {
    this.approvalCallback = cb;
  }

  /**
   * Safely invoke the approval callback, swallowing any errors to avoid
   * disrupting the token lifecycle.
   */
  private emitApprovalEvent(event: ApprovalEvent): void {
    if (!this.approvalCallback) return;
    try {
      this.approvalCallback(event);
    } catch {
      // Callback failure must not break token lifecycle
    }
  }

  private normalizeValue(value: any): any {
    // Type tags stop JSON.stringify from collapsing distinct payloads.
    // Infinity, -Infinity, and NaN would otherwise become null, and a token
    // for null would authorize a different value on the native forward path.
    if (value === null) return ["z"];
    if (Array.isArray(value)) return ["a", value.map((item) => this.normalizeValue(item))];
    if (typeof value === "number") {
      if (!Number.isFinite(value)) {
        return ["n", Number.isNaN(value) ? "NaN" : String(value)];
      }
      return ["n", value];
    }
    if (typeof value === "string") return ["s", value];
    if (typeof value === "boolean") return ["b", value];
    if (typeof value === "object") {
      // Null prototype so "__proto__" is an own key. A normal {} assignment
      // drops it, and the hash would then authorize a different payload.
      const normalized: Record<string, unknown> = Object.create(null);
      for (const key of Object.keys(value).sort()) {
        normalized[key] = this.normalizeValue(value[key]);
      }
      return ["o", normalized];
    }
    return ["u", String(value)];
  }

  private hashArgs(args: unknown, approvalScope?: string): string {
    const serialized = JSON.stringify(this.normalizeValue(args ?? {}));
    // A leading NUL keeps scoped hashes outside the legacy JSON domain.
    const binding = approvalScope === undefined
      ? serialized
      : `\0evokore-proxy-http-v1\0${approvalScope}\0${serialized}`;
    return crypto.createHash("sha256").update(binding).digest("hex");
  }

  private readDeniedTokenState(): DeniedTokenState {
    return readDeniedTokenStateFromDisk();
  }

  private deniedStateIncludes(token: string, entries: DeniedTokenEntry[]): boolean {
    return deniedEntriesInclude(token, entries);
  }

  private persistDeniedToken(token: string, expiresAt: number, entries: DeniedTokenEntry[]): boolean {
    if (this.deniedStateIncludes(token, entries)) return false;
    try {
      const stateDir = evokoreStateDir();
      mkdirPrivateSync(stateDir);
      const dest = deniedTokensPath();
      const now = Date.now();
      const next: DeniedTokenEntry[] = [
        ...entries.filter((entry) => entry.expiresAt === undefined || entry.expiresAt > now),
        { token, deniedAt: now, expiresAt },
      ];
      atomicWriteJson(dest, next);
      return true;
    } catch {
      return false;
    }
  }

  private purgeExpiredTokens(deniedEntries?: DeniedTokenEntry[]): boolean {
    const deniedState = deniedEntries
      ? { available: true as const, entries: deniedEntries }
      : this.readDeniedTokenState();
    if (!deniedState.available) return false;
    const now = Date.now();
    let removed = false;
    for (const [token, metadata] of this.pendingTokens.entries()) {
      if (metadata.expiresAt <= now || this.deniedStateIncludes(token, deniedState.entries)) {
        this.pendingTokens.delete(token);
        removed = true;
      }
    }
    if (removed) this.persistFullPendingTokensSafe("purgeExpiredTokens");
    return true;
  }

  private persistFullPendingTokensSafe(context: string): void {
    try {
      this.persistFullPendingTokens();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[EVOKORE] HITL full-token persist failed (${context}): ${msg}`);
    }
  }

  /**
   * Rehydrate full HITL tokens from `{EVOKORE_HOME}/pending-tokens-full.json`
   * so validateToken works after a same-process MCP restart (dashboard
   * truncated pending-approvals.json alone is not enough).
   *
   * ENOENT is the only silent success. Invalid or duplicate rows set
   * `fullTokensLoadError` so a later persist copies dest to
   * `pending-tokens-full.json.bak` and refuses to overwrite it.
   * Never logs token values.
   */
  loadFullPendingTokens(): void {
    try {
      this.withStateLock("load-pending-tokens", () => this.loadFullPendingTokensUnlocked());
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code || "state-error";
      console.error(`[EVOKORE] HITL full-token load failed: ${code}`);
    }
  }

  private loadFullPendingTokensUnlocked(): void {
    const wasLoaded = this.fullTokensLoaded;
    // A missing row is authoritative too: consumed tokens must never survive
    // in a stale process map and be written back by its next mutation.
    this.pendingTokens = new Map();
    const deniedState = this.readDeniedTokenState();
    if (!deniedState.available) return;
    const file = pendingTokensFullPath();
    let rawText: string;
    try {
      rawText = readFileRetrySync(file, "utf8");
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT" && isLegitimatelyMissingStateFile(file)) {
        this.fullTokensLoaded = true;
        this.fullTokensLoadError = false;
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[EVOKORE] HITL full-token load failed: ${msg}`);
      this.fullTokensLoadError = true;
      this.fullTokensLoaded = true;
      return;
    }

    let raw: unknown;
    try {
      raw = JSON.parse(rawText);
    } catch {
      console.error(
        "[EVOKORE] HITL full-token load failed: JSON parse error (refusing later persist over dest)"
      );
      this.fullTokensLoadError = true;
      this.fullTokensLoaded = true;
      return;
    }
    if (!isFullPendingTokenState(raw)) {
      const reason = Array.isArray(raw) ? "invalid rows or duplicate identities" : "payload is not an array";
      console.error(
        `[EVOKORE] HITL full-token load failed: ${reason} (refusing later persist over dest)`
      );
      this.fullTokensLoadError = true;
      this.fullTokensLoaded = true;
      return;
    }

    const now = Date.now();
    this.fullTokensLoadError = false;
    const maxExpiresAt = now + SecurityManager.TOKEN_TTL_MS;
    let loaded = 0;
    for (const entry of raw) {
      if (!entry || typeof entry.token !== "string" || !SecurityManager.TOKEN_RE.test(entry.token)) {
        continue;
      }
      if (this.deniedStateIncludes(entry.token, deniedState.entries)) continue;
      if (typeof entry.toolName !== "string" || typeof entry.argsHash !== "string") continue;
      if (typeof entry.expiresAt !== "number" || entry.expiresAt <= now) continue;
      // Do not clamp a too-long TTL upward — reject far-future expiresAt.
      if (entry.expiresAt > maxExpiresAt) continue;
      const meta: PendingTokenMeta = {
        toolName: entry.toolName,
        argsHash: entry.argsHash,
        expiresAt: entry.expiresAt,
      };
      if (typeof entry.approvedAt === "number" && Number.isFinite(entry.approvedAt)) meta.approvedAt = entry.approvedAt;
      this.pendingTokens.set(entry.token, meta);
      loaded++;
    }
    this.fullTokensLoaded = true;
    if (loaded > 0 && !wasLoaded) {
      console.error(`[EVOKORE] Rehydrated ${loaded} HITL pending token(s) from disk`);
      this.persistPendingApprovals();
    }
    this.applyFileApprovalsUnlocked();
  }

  private persistFullPendingTokens(): void {
    const deniedState = this.readDeniedTokenState();
    if (!deniedState.available) {
      throw new Error("HITL denied-token state unavailable; refusing pending-token persist");
    }
    const dest = pendingTokensFullPath();
    if (this.fullTokensLoadError) {
      const bak = dest + ".bak";
      try {
        if (fsSync.existsSync(dest) && !fsSync.existsSync(bak)) {
          fsSync.copyFileSync(dest, bak);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[EVOKORE] HITL full-token bak copy failed: ${msg}`);
      }
      throw new Error("HITL full-token persist refused: previous load failed");
    }

    const stateDir = evokoreStateDir();
    mkdirPrivateSync(stateDir);
    const now = Date.now();
    const list: Array<{
      token: string;
      toolName: string;
      argsHash: string;
      expiresAt: number;
      approvedAt?: number;
    }> = [];
    for (const [token, meta] of this.pendingTokens.entries()) {
      if (meta.expiresAt <= now || this.deniedStateIncludes(token, deniedState.entries)) continue;
      list.push({
        token,
        toolName: meta.toolName,
        argsHash: meta.argsHash,
        expiresAt: meta.expiresAt,
        ...(meta.approvedAt != null ? { approvedAt: meta.approvedAt } : {}),
      });
    }
    // The map was refreshed from disk under this transaction's lock. Persist
    // all live rows, including other processes' tokens; never a stale snapshot.
    atomicWriteJson(dest, list);
  }

  generateToken(toolName: string, args: unknown, approvalScope?: string): string {
    const locked = this.withStateLock("generate-token", () => this.generateTokenUnlocked(toolName, args, approvalScope));
    if (!locked.acquired) throw new Error("HITL state lock unavailable; refusing to issue token");
    const token = locked.value;
    const metadata = this.pendingTokens.get(token);
    if (metadata) {
      this.emitApprovalEvent({
        type: "approval_requested",
        data: {
          token: token.substring(0, 8) + "...",
          toolName,
          expiresAt: metadata.expiresAt,
          createdAt: metadata.expiresAt - SecurityManager.TOKEN_TTL_MS,
        },
      });
    }
    return token;
  }

  private generateTokenUnlocked(toolName: string, args: unknown, approvalScope?: string): string {
    const deniedState = this.readDeniedTokenState();
    if (!deniedState.available) {
      throw new Error("HITL denied-token state unavailable; refusing to issue token");
    }
    if (!this.fullTokensLoaded) this.loadFullPendingTokensUnlocked();
    if (!this.purgeExpiredTokens(deniedState.entries)) {
      throw new Error("HITL denied-token state unavailable; refusing to issue token");
    }
    if (this.pendingTokens.size >= SecurityManager.MAX_PENDING_TOKENS) {
      console.error(
        `[EVOKORE] HITL pending token cap reached (${this.pendingTokens.size}); refusing generateToken`
      );
      throw new Error(
        `HITL pending token cap reached (${SecurityManager.MAX_PENDING_TOKENS} live unexpired tokens); refuse generateToken`
      );
    }
    const token = crypto.randomBytes(16).toString("hex");
    const expiresAt = Date.now() + SecurityManager.TOKEN_TTL_MS;
    this.pendingTokens.set(token, {
      toolName,
      argsHash: this.hashArgs(args, approvalScope),
      expiresAt,
    });
    try {
      // The full-token file is authoritative. Publish the display mirror only
      // after the full-token write succeeds.
      this.persistFullPendingTokens();
      this.persistPendingApprovals(deniedState.entries);
    } catch (err) {
      this.pendingTokens.delete(token);
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[EVOKORE] HITL full-token persist failed (generateToken): ${msg}`);
      throw err;
    }
    return token;
  }

  validateToken(toolName: string, token: string, args: unknown, approvalScope?: string): boolean {
    try {
      const locked = this.withStateLock("validate-token", () => this.validateTokenUnlocked(toolName, token, args, approvalScope));
      return locked.acquired && locked.value;
    } catch {
      return false;
    }
  }

  private validateTokenUnlocked(toolName: string, token: string, args: unknown, approvalScope?: string): boolean {
    if (!this.fullTokensLoaded) this.loadFullPendingTokensUnlocked();
    const deniedState = this.readDeniedTokenState();
    if (!deniedState.available) return false;
    if (this.checkDeniedTokens(token, deniedState.entries) !== "not_denied") return false;
    if (!this.purgeExpiredTokens(deniedState.entries)) return false;
    // H2: reload file-based dashboard acknowledgements from the HTTP UI.
    if (!this.applyFileApprovalsUnlocked()) return false;
    const metadata = this.pendingTokens.get(token);
    if (!metadata) return false;
    if (metadata.toolName !== toolName) return false;
    if (metadata.expiresAt <= Date.now()) return false;
    if (metadata.argsHash !== this.hashArgs(args, approvalScope)) return false;
    // H2: multi-tenant HTTP can require dashboard/out-of-band approve first.
    // approvedAt is set by approveToken or loaded from approved-tokens.json.
    if (SecurityManager.hitlStrictEnabled() && !metadata.approvedAt) {
      return false;
    }
    return true;
  }

  /**
   * Merge operator acks from `{EVOKORE_HOME}/approved-tokens.json`.
   * Entries carry a unique hex prefix and, when available, the exact token.
   * Written by the authenticated dashboard HTTP approval route.
   */
  applyFileApprovals(): boolean {
    try {
      const locked = this.withStateLock("apply-approval-acks", () => this.applyFileApprovalsUnlocked());
      return locked.acquired && locked.value;
    } catch {
      return false;
    }
  }

  private applyFileApprovalsUnlocked(): boolean {
    const deniedState = this.readDeniedTokenState();
    if (!deniedState.available) return false;
    try {
      const file = approvedTokensPath();
      if (!fsSync.existsSync(file)) return true;
      const raw = JSON.parse(readFileRetrySync(file, "utf8"));
      if (!Array.isArray(raw)) return true;
      let changed = false;
      const updated = new Map(this.pendingTokens);
      for (const entry of raw) {
        if (!entry || typeof entry.prefix !== "string" || !/^[0-9a-f]{8,32}$/i.test(entry.prefix)) continue;
        const prefix = entry.prefix.toLowerCase();
        const approvedAt =
          typeof entry.approvedAt === "number" ? entry.approvedAt : Date.now();
        const matches = Array.from(this.pendingTokens.entries()).filter(([token, meta]) =>
          token.startsWith(prefix)
          && meta.expiresAt > Date.now()
          && !meta.approvedAt
          && !this.deniedStateIncludes(token, deniedState.entries)
          && (typeof entry.token !== "string" || token === entry.token)
        );
        if (matches.length !== 1) continue;
        const [token, meta] = matches[0];
        updated.set(token, { ...meta, approvedAt });
        changed = true;
      }
      if (changed) {
        this.pendingTokens = updated;
        this.persistPendingApprovals();
        this.persistFullPendingTokensSafe("applyFileApprovals");
      }
      return true;
    } catch {
      // No acknowledgement is applied unless the persisted file parses.
      return true;
    }
  }

  /**
   * Record a file-based approval ack (used by dashboard HTTP path and tests).
   * Prefix is the first 8+ hex chars of the full token.
   */
  static writeFileApproval(prefix: string, approvedAt: number = Date.now(), token?: string): boolean {
    if (!/^[0-9a-f]{8,16}$/i.test(prefix)) return false;
    if (token !== undefined && !SecurityManager.TOKEN_RE.test(token)) return false;
    let lock: HitlStateLockHandle | null;
    try {
      lock = hitlStateLock.tryAcquire(evokoreStateDir(), "write-file-approval");
    } catch {
      return false;
    }
    if (!lock) {
      console.error(`[EVOKORE] HITL state lock unavailable (write-file-approval): busy\n${hitlStateLock.describeBusy(evokoreStateDir())}`);
      return false;
    }
    let result = false;
    try {
      result = SecurityManager.writeFileApprovalUnlocked(prefix, approvedAt, token);
    } catch {
      result = false;
    }
    return lock.release() && result;
  }

  private static writeFileApprovalUnlocked(prefix: string, approvedAt: number, token?: string): boolean {
    const deniedState = readDeniedTokenStateFromDisk();
    if (!deniedState.available || (token && deniedEntriesInclude(token, deniedState.entries))) return false;
    try {
      const file = approvedTokensPath();
      const dir = evokoreStateDir();
      if (!fsSync.existsSync(dir)) mkdirPrivateSync(dir);
      let list: Array<{ prefix: string; approvedAt: number; token?: string }> = [];
      if (fsSync.existsSync(file)) {
        try {
          const parsed = JSON.parse(readFileRetrySync(file, "utf8"));
          if (!Array.isArray(parsed)) return false;
          list = parsed;
        } catch {
          // Preserve existing acknowledgement state; a corrupt file must not
          // be replaced with a partial list plus a new approval.
          return false;
        }
      }
      list = list.filter((e) => e && (
        token
          ? typeof e.token !== "string" || e.token.toLowerCase() !== token.toLowerCase()
          : typeof e.token === "string" || typeof e.prefix !== "string" || e.prefix.toLowerCase() !== prefix.toLowerCase()
      ));
      list.push({ prefix: prefix.toLowerCase(), approvedAt, ...(token ? { token } : {}) });
      // Keep file small
      if (list.length > 200) list = list.slice(-200);
      atomicWriteJson(file, list);
      return true;
    } catch {
      return false;
    }
  }

  consumeToken(token: string): boolean {
    try {
      const locked = this.withStateLock("consume-token", () => this.consumeTokenUnlocked(token));
      if (!locked.acquired || !locked.value) return false;
      const consumedMeta = locked.value;
      this.emitApprovalEvent({
        type: "approval_granted",
        data: { token: token.substring(0, 8) + "...", toolName: consumedMeta.toolName },
      });
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code || "state-error";
      console.error(`[EVOKORE] HITL consume failed closed: ${code}`);
      return false;
    }
  }

  private consumeTokenUnlocked(token: string): PendingTokenMeta | false {
    if (!SecurityManager.TOKEN_RE.test(token)) return false;
    if (!this.fullTokensLoaded) this.loadFullPendingTokensUnlocked();
    const deniedState = this.readDeniedTokenState();
    if (!deniedState.available || this.deniedStateIncludes(token, deniedState.entries)) return false;
    const meta = this.pendingTokens.get(token);
    if (!meta || meta.expiresAt <= Date.now()) return false;
    if (SecurityManager.hitlStrictEnabled() && !meta.approvedAt) return false;

    // Recheck the shared authoritative file after taking the lock. A dashboard
    // denial or another completed consume must win over an earlier validation.
    const rows = readFullPendingTokenEntries();
    const currentRow = rows.find((entry) => entry.token === token);
    if (!currentRow
      || typeof currentRow.expiresAt !== "number"
      || currentRow.expiresAt <= Date.now()
      || currentRow.toolName !== meta.toolName
      || currentRow.argsHash !== meta.argsHash
      || currentRow.expiresAt !== meta.expiresAt
      || (SecurityManager.hitlStrictEnabled() && !currentRow.approvedAt)
      || this.deniedStateIncludes(token, deniedState.entries)) return false;

    const nextRows = rows.filter((entry) => entry.token !== token);
    // This atomic full-token rewrite is the one-time dispatch authorization
    // commit. Do not change memory or dispatch if it fails.
    atomicWriteJson(pendingTokensFullPath(), nextRows);
    this.pendingTokens.delete(token);
    this.persistPendingApprovals(deniedState.entries);
    return meta;
  }

  /**
   * Returns a list of pending (non-expired) approval tokens for display in the UI.
   * Token values are truncated for display — only the first 8 characters are shown
   * in `token`. Full tokens are never exposed through this method. Deny operations
   * accept a prefix (minimum 8 hex characters) via `denyToken()`.
   */
  getPendingApprovals(): Array<{
    token: string;
    toolName: string;
    expiresAt: number;
    createdAt: number;
    approvedAt?: number;
  }> {
    try {
      const locked = this.withStateLock("list-pending-approvals", () => this.getPendingApprovalsUnlocked());
      if (!locked.acquired) throw new Error("HITL state lock unavailable");
      return locked.value;
    } catch (error) {
      if (error instanceof Error && error.message === "HITL denied-token state unavailable") throw error;
      throw new Error("HITL denied-token state unavailable");
    }
  }

  private getPendingApprovalsUnlocked(): Array<{
    token: string;
    toolName: string;
    expiresAt: number;
    createdAt: number;
    approvedAt?: number;
  }> {
    const deniedState = this.readDeniedTokenState();
    if (!deniedState.available) {
      throw new Error("HITL denied-token state unavailable");
    }
    return this.buildPendingApprovals(deniedState.entries);
  }

  private buildPendingApprovals(deniedEntries: DeniedTokenEntry[]): Array<{
    token: string;
    toolName: string;
    expiresAt: number;
    createdAt: number;
    approvedAt?: number;
  }> {
    const now = Date.now();
    return Array.from(this.pendingTokens.entries())
      .filter(([token, meta]) => meta.expiresAt > now && !this.deniedStateIncludes(token, deniedEntries))
      .map(([token, meta]) => ({
        token: token.substring(0, 8) + "...",
        toolName: meta.toolName,
        expiresAt: meta.expiresAt,
        createdAt: meta.expiresAt - SecurityManager.TOKEN_TTL_MS,
        approvedAt: meta.approvedAt,
      }));
  }

  /**
   * Mark a token as operator-approved by its prefix without consuming it.
   * This keeps the existing client retry contract intact for internal callers.
   * Mirrors the exact live token to approved-tokens.json so the dashboard and
   * strict HITL can observe the approval without widening a prefix acknowledgement.
   */
  approveToken(tokenPrefix: string): boolean {
    if (typeof tokenPrefix !== "string" || !/^[0-9a-f]{8,16}$/i.test(tokenPrefix)) return false;
    try {
      let event: ApprovalEvent | false = false;
      const locked = this.withStateLock("approve-token", () => {
        event = this.approveTokenUnlocked(tokenPrefix);
        return event !== false;
      });
      if (!locked.acquired || !locked.value || !event) return false;
      this.emitApprovalEvent(event);
      return true;
    } catch {
      return false;
    }
  }

  private approveTokenUnlocked(tokenPrefix: string): ApprovalEvent | false {
    const normalizedPrefix = tokenPrefix.toLowerCase();
    const resolved = this.resolveUnexpiredTokenForPrefixUnlocked(normalizedPrefix);
    if (!("token" in resolved)) return false;

    const token = resolved.token;
    const meta = this.pendingTokens.get(token);
    const deniedState = this.readDeniedTokenState();
    if (!deniedState.available
      || !meta
      || meta.approvedAt
      || meta.expiresAt <= Date.now()
      || this.deniedStateIncludes(token, deniedState.entries)) {
      return false;
    }

    const approvedAt = Date.now();
    if (!SecurityManager.writeFileApprovalUnlocked(normalizedPrefix, approvedAt, token)) return false;
    this.pendingTokens.set(token, { ...meta, approvedAt });
    this.persistPendingApprovals(deniedState.entries);
    this.persistFullPendingTokensSafe("approveToken");
    return {
      type: "approval_acknowledged",
      data: {
        prefix: normalizedPrefix,
        token: token.substring(0, 8) + "...",
        toolName: meta.toolName,
        approvedAt,
      },
    };
  }

  /**
   * Resolve a displayed hex prefix to exactly one unexpired pending token.
   * Server-side only — the returned full token must not be sent to the browser.
   */
  resolveUnexpiredTokenForPrefix(
    prefix: string
  ): { token: string } | { error: "invalid" | "not_found" | "ambiguous" | "unavailable" } {
    if (typeof prefix !== "string" || !/^[0-9a-f]{8,16}$/i.test(prefix)) {
      return { error: "invalid" };
    }
    try {
      const locked = this.withStateLock("resolve-token-prefix", () => this.resolveUnexpiredTokenForPrefixUnlocked(prefix));
      return locked.acquired ? locked.value : { error: "unavailable" };
    } catch {
      return { error: "unavailable" };
    }
  }

  private resolveUnexpiredTokenForPrefixUnlocked(
    prefix: string
  ): { token: string } | { error: "invalid" | "not_found" | "ambiguous" | "unavailable" } {
    if (!this.fullTokensLoaded) this.loadFullPendingTokensUnlocked();
    const deniedState = this.readDeniedTokenState();
    if (!deniedState.available) return { error: "unavailable" };
    if (!this.applyFileApprovalsUnlocked()) return { error: "unavailable" };
    const normalized = prefix.toLowerCase();
    const now = Date.now();
    const matches: Array<[string, PendingTokenMeta]> = [];
    let rows: Array<Record<string, unknown>>;
    try {
      rows = readFullPendingTokenEntries();
    } catch {
      return { error: "unavailable" };
    }
    for (const row of rows) {
      if (typeof row.token !== "string" || !SecurityManager.TOKEN_RE.test(row.token)
        || typeof row.expiresAt !== "number" || row.expiresAt <= now
        || !row.token.startsWith(normalized)
        || this.deniedStateIncludes(row.token, deniedState.entries)) continue;
      const meta = this.pendingTokens.get(row.token);
      if (meta && meta.expiresAt > now) matches.push([row.token, meta]);
    }
    if (matches.length === 0) return { error: "not_found" };
    if (matches.length > 1) return { error: "ambiguous" };
    if (matches[0][1].approvedAt) return { error: "not_found" };
    return { token: matches[0][0] };
  }

  /**
   * Deny a token by its full value (timing-safe comparison) or by prefix
   * (minimum 8 hex characters). Prefix deny requires a unique unexpired match;
   * unmatched, expired, or ambiguous prefixes are rejected with no mutation.
   * Marks the token as consumed so it cannot be used for approval.
   */
  denyToken(token: string): boolean {
    if (typeof token !== "string") return false;
    try {
      let event: ApprovalEvent | false = false;
      const locked = this.withStateLock("deny-token", () => {
        event = this.denyTokenUnlocked(token);
        return event !== false;
      });
      if (!locked.acquired || !locked.value || !event) return false;
      this.emitApprovalEvent(event);
      return true;
    } catch {
      return false;
    }
  }

  private denyTokenUnlocked(token: string): ApprovalEvent | false {
    if (token.length >= 8 && token.length <= 16 && /^[0-9a-f]+$/i.test(token)) {
      const resolved = this.resolveUnexpiredTokenForPrefixUnlocked(token);
      if (!("token" in resolved)) return false;
      token = resolved.token;
    }
    if (!SecurityManager.TOKEN_RE.test(token)) return false;

    const currentlyPending = this.resolveUnexpiredTokenForPrefixUnlocked(token.slice(0, 16));
    if (!("token" in currentlyPending) || currentlyPending.token !== token) return false;

    const exact = Array.from(this.pendingTokens.entries()).find(([pendingToken]) => {
      const pendingBuf = Buffer.from(pendingToken, "utf8");
      const tokenBuf = Buffer.from(token, "utf8");
      return tokenBuf.length === pendingBuf.length && crypto.timingSafeEqual(tokenBuf, pendingBuf);
    });
    if (!exact) return false;
    const [pendingToken, meta] = exact;
    if (meta.expiresAt <= Date.now() || meta.approvedAt) return false;

    const deniedState = this.readDeniedTokenState();
    if (!deniedState.available || this.deniedStateIncludes(pendingToken, deniedState.entries)) return false;
    // The durable tombstone precedes both local removal and the pending-file
    // projection, so a failed full-token write cannot revive this capability.
    if (!this.persistDeniedToken(pendingToken, meta.expiresAt, deniedState.entries)) return false;

    this.pendingTokens.delete(pendingToken);
    this.persistPendingApprovals([...deniedState.entries, { token: pendingToken, deniedAt: Date.now(), expiresAt: meta.expiresAt }]);
    this.persistFullPendingTokensSafe("denyToken");
    return {
      type: "approval_denied",
      data: { token: pendingToken.substring(0, 8) + "..." },
    };
  }

  /**
   * Persist pending approvals to a shared JSON file so the dashboard
   * (a separate process) can read and display them.
   * Uses atomic write (write to .tmp then rename) to avoid partial reads.
   */
  private persistPendingApprovals(deniedEntries?: DeniedTokenEntry[]): void {
    try {
      const stateDir = evokoreStateDir();
      mkdirPrivateSync(stateDir);
      const deniedState = deniedEntries
        ? { available: true as const, entries: deniedEntries }
        : this.readDeniedTokenState();
      if (!deniedState.available) return;
      const pending = this.buildPendingApprovals(deniedState.entries);
      const dest = pendingApprovalsPath();
      atomicWriteJson(dest, pending);
    } catch {
      // Fail silently — the UI is a convenience, not critical path
    }
  }

  /**
   * Check if a token has been denied via the dashboard UI.
   * The dashboard writes denied full tokens to a JSON file.
   * Uses timing-safe comparison to prevent timing attacks.
   */
  private checkDeniedTokens(
    token: string,
    entries?: DeniedTokenEntry[]
  ): "unavailable" | "denied" | "not_denied" {
    const state = entries
      ? { available: true as const, entries }
      : this.readDeniedTokenState();
    if (!state.available) return "unavailable";
    return this.deniedStateIncludes(token, state.entries) ? "denied" : "not_denied";
  }

  /**
   * H2: when EVOKORE_HITL_STRICT=true, tokens must be operator-approved
   * (approvedAt via internal approval or approved-tokens.json file written
   * by the dashboard) before validateToken succeeds.
   * Default false preserves trusted-LAN self-service retry behavior.
   * The dashboard writes file acknowledgements through its HTTP approval API.
   */
  static hitlStrictEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
    return String(env.EVOKORE_HITL_STRICT || "").toLowerCase() === "true";
  }
}
