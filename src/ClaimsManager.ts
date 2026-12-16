// @AI:NAV[SEC:imports] Import declarations
import fs from "fs/promises";
import type { Dirent } from "fs";
import path from "path";
import crypto from "crypto";
import { Tool } from "@modelcontextprotocol/sdk/types.js";
import { resolveEvokoreHome } from "./evokoreHome";
import { isLegitimatelyMissingStateFile } from "./stateFileStatus";
import { getProcessStart, isSameProcessAlive } from "./ownedLock";
// @AI:NAV[END:imports]

const DEFAULT_TTL_MS = 30_000;
/**
 * An empty or unparseable claim file younger than this is a claim its creator is still writing (open 'wx' and the JSON
 * write are two steps), so it counts as held, never as stale. An older one was left by a crash and is cleaned up.
 */
const UNPARSEABLE_CLAIM_GRACE_MS = 30_000;

/** Injectable seams (tests only); production uses the defaults. */
export interface ClaimsManagerDeps {
  /** Start token of our own pid; read BEFORE the claim file is created (the win32 PowerShell probe can take seconds). */
  getProcessStart?: (pid: number) => string | null;
}

// @AI:NAV[SEC:interface-claim] interface Claim
export interface Claim {
  resource: string;
  agentId: string;
  pid: number;
  /** Process start token of `pid` at acquire time (scripts/lib/process-identity.js); absent on pre-WP-K claims. */
  processStart?: string;
  acquired: string;
  ttlMs: number;
  expiresAt: string;
}
// @AI:NAV[END:interface-claim]

// @AI:NAV[SEC:interface-claimwithstatus] interface ClaimWithStatus
export interface ClaimWithStatus extends Claim {
  expired: boolean;
  processDead: boolean;
}
// @AI:NAV[END:interface-claimwithstatus]

// @AI:NAV[SEC:interface-sweepresult] interface SweepResult
export interface SweepResult {
  swept: number;
  alive: number;
}
// @AI:NAV[END:interface-sweepresult]

/**
 * ClaimsManager provides an exclusive-claim primitive backed by sentinel files
 * under `~/.evokore/.claims/`. Each claim is a `{sha1(resource)}.lock` file
 * created atomically via `fs.promises.open(path, 'wx')`.
 *
 * Operations:
 *  - acquire: atomically create a lock (auto-cleans stale/dead-PID claims)
 *  - release: remove our own lock (idempotent, checks agent ownership)
 *  - list: list all current claims with staleness metadata
 *  - sweep: remove expired and dead-PID claims
 */
// @AI:NAV[SEC:class-claimsmanager] class ClaimsManager
export class ClaimsManager {
  private readonly claimsDir: string;
  private readonly deps: ClaimsManagerDeps;

  constructor(claimsDir?: string, deps: ClaimsManagerDeps = {}) {
    this.claimsDir = claimsDir ?? path.join(resolveEvokoreHome(), ".claims");
    this.deps = deps;
  }

  /** Owner is trusted router metadata, never an agent/resource argument. */
  forOwner(owner?: string): ClaimsManager {
    if (owner === undefined) return this;
    const key = crypto.createHash("sha256").update(owner).digest("hex");
    return new ClaimsManager(path.join(this.claimsDir, "owners", key), this.deps);
  }

  getClaimsDir(): string {
    return this.claimsDir;
  }

  private claimPathFor(resource: string): string {
    const hash = crypto.createHash("sha1").update(resource).digest("hex");
    return path.join(this.claimsDir, `${hash}.lock`);
  }

  private async ensureDir(): Promise<void> {
    await fs.mkdir(this.claimsDir, { recursive: true });
  }

  /**
   * pid + start token (WP-K): a recycled pid is a DIFFERENT process, so it no longer keeps a dead holder's claim alive.
   * No token recorded (older claim) or unreadable now -> falls back to the pid check alone. EPERM counts as alive.
   */
  private isProcessAlive(pid: number, processStart?: string | null): boolean {
    return isSameProcessAlive(pid, processStart ?? null);
  }

  private isExpired(claim: Claim, now: number = Date.now()): boolean {
    const exp = Date.parse(claim.expiresAt);
    if (!Number.isFinite(exp)) return true;
    return exp < now;
  }

  private async readClaimFile(claimPath: string): Promise<Claim | null> {
    try {
      const raw = await fs.readFile(claimPath, "utf8");
      const parsed = JSON.parse(raw);
      if (
        parsed &&
        typeof parsed.resource === "string" &&
        typeof parsed.agentId === "string" &&
        typeof parsed.pid === "number" &&
        typeof parsed.acquired === "string" &&
        typeof parsed.ttlMs === "number" &&
        typeof parsed.expiresAt === "string"
      ) {
        if (typeof parsed.processStart !== "string") delete parsed.processStart; // never let a malformed token read as "pid reused"
        return parsed as Claim;
      }
      return null;
    } catch {
      return null;
    }
  }

  /** True when the file exists and was modified within the grace window (a creator may still be writing it). A vanished file is not young. */
  private async isYoungClaimFile(claimPath: string): Promise<boolean> {
    try {
      const stat = await fs.stat(claimPath);
      return Date.now() - stat.mtimeMs < UNPARSEABLE_CLAIM_GRACE_MS;
    } catch {
      return false;
    }
  }

  async acquire(resource: string, agentId: string, ttlMs: number = DEFAULT_TTL_MS): Promise<Claim> {
    if (!resource || typeof resource !== "string") {
      throw new Error("acquire: 'resource' must be a non-empty string");
    }
    if (!agentId || typeof agentId !== "string") {
      throw new Error("acquire: 'agentId' must be a non-empty string");
    }
    const ttl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : DEFAULT_TTL_MS;

    await this.ensureDir();
    const claimPath = this.claimPathFor(resource);

    // Probe our start token BEFORE creating the file: on win32 without koffi it is a PowerShell spawn (seconds), and the
    // claim file must never sit empty that long (a concurrent acquirer would read it as unparseable).
    const processStart = (this.deps.getProcessStart ?? getProcessStart)(process.pid);

    // Attempt exclusive create; if it fails with EEXIST, inspect staleness and retry once.
    for (let attempt = 0; attempt < 2; attempt++) {
      let handle: fs.FileHandle | null = null;
      try {
        handle = await fs.open(claimPath, "wx");
        const now = new Date();
        const claim: Claim = {
          resource,
          agentId,
          pid: process.pid,
          ...(processStart ? { processStart } : {}),
          acquired: now.toISOString(),
          ttlMs: ttl,
          expiresAt: new Date(now.getTime() + ttl).toISOString(),
        };
        await handle.writeFile(JSON.stringify(claim), { encoding: "utf8" });
        return claim;
      } catch (err: any) {
        if (err && err.code === "EEXIST") {
          // Inspect the existing claim; if stale, clean it up and retry.
          const existing = await this.readClaimFile(claimPath);
          if (!existing) {
            // Empty/unparseable: a young file is a claim still being written (held); an old one was left by a crash (stale).
            if (await this.isYoungClaimFile(claimPath)) {
              throw new Error(
                `Resource '${resource}' is already claimed by another agent (its claim record is not readable yet; the claim file is younger than ${UNPARSEABLE_CLAIM_GRACE_MS} ms)`
              );
            }
            try { await fs.unlink(claimPath); } catch { /* ignore */ }
            continue;
          }
          const expired = this.isExpired(existing);
          const dead = !this.isProcessAlive(existing.pid, existing.processStart);
          if (expired || dead) {
            try { await fs.unlink(claimPath); } catch { /* ignore */ }
            continue;
          }
          throw new Error(
            `Resource '${resource}' is already claimed by agent '${existing.agentId}' (pid ${existing.pid}, expires ${existing.expiresAt})`
          );
        }
        throw err;
      } finally {
        if (handle) {
          try { await handle.close(); } catch { /* ignore */ }
        }
      }
    }
    throw new Error(`Failed to acquire claim for '${resource}' after retry`);
  }

  async release(resource: string, agentId: string): Promise<boolean> {
    const claimPath = this.claimPathFor(resource);
    const existing = await this.readClaimFile(claimPath);
    if (!existing) return false;
    if (existing.agentId !== agentId && !this.isExpired(existing)) {
      return false;
    }
    try {
      await fs.unlink(claimPath);
      return true;
    } catch (err: any) {
      // Gone only when the nearest existing ancestor is a directory (win32 reports ENOENT under a regular file).
      if (err && err.code === "ENOENT" && isLegitimatelyMissingStateFile(claimPath)) return false;
      throw err;
    }
  }

  /** readdir where only a legitimately absent directory is empty; EACCES/EIO/a regular-file ancestor throw (D2-5). */
  private async readdirOrEmpty<T>(dir: string, read: () => Promise<T[]>): Promise<T[]> {
    try { return await read(); }
    catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT" && isLegitimatelyMissingStateFile(dir)) return [];
      throw error;
    }
  }

  async list(): Promise<ClaimWithStatus[]> {
    await this.ensureDir();
    const entries = await this.readdirOrEmpty(this.claimsDir, () => fs.readdir(this.claimsDir));
    const now = Date.now();
    const claims: ClaimWithStatus[] = [];
    for (const entry of entries) {
      if (!entry.endsWith(".lock")) continue;
      const full = path.join(this.claimsDir, entry);
      const claim = await this.readClaimFile(full);
      if (!claim) continue;
      claims.push({
        ...claim,
        expired: this.isExpired(claim, now),
        processDead: !this.isProcessAlive(claim.pid, claim.processStart),
      });
    }
    return claims;
  }

  async sweep(options?: { includeOwners?: boolean }): Promise<SweepResult> {
    await this.ensureDir();
    const entries = await this.readdirOrEmpty(this.claimsDir, () => fs.readdir(this.claimsDir));
    const now = Date.now();
    let swept = 0;
    let alive = 0;
    for (const entry of entries) {
      if (!entry.endsWith(".lock")) continue;
      const full = path.join(this.claimsDir, entry);
      const claim = await this.readClaimFile(full);
      if (!claim) {
        // A young unparseable file is a claim still being written: leave it. An older corrupt/unparseable one — sweep it.
        if (await this.isYoungClaimFile(full)) { alive++; continue; }
        try { await fs.unlink(full); swept++; } catch { /* ignore */ }
        continue;
      }
      const expired = this.isExpired(claim, now);
      const dead = !this.isProcessAlive(claim.pid, claim.processStart);
      if (expired || dead) {
        try {
          await fs.unlink(full);
          swept++;
        } catch {
          // Raced unlink — still counts as swept.
          swept++;
        }
      } else {
        alive++;
      }
    }
    // Cross-owner sweeping is reserved for the trusted background janitor.
    if (options?.includeOwners) {
      const ownerFailures: unknown[] = [];
      const ownersDir = path.join(this.claimsDir, "owners");
      const owners: Dirent[] = await this.readdirOrEmpty(ownersDir, () => fs.readdir(ownersDir, { withFileTypes: true }));
      for (const owner of owners) {
        if (!owner.isDirectory() || !/^[a-f0-9]{64}$/.test(owner.name)) continue;
        // One broken owner directory must not starve the sweep of every other owner: collect, keep sweeping, report at the end.
        try {
          const result = await new ClaimsManager(path.join(ownersDir, owner.name)).sweep();
          swept += result.swept;
          alive += result.alive;
        } catch (error) { ownerFailures.push(error); }
      }
      if (ownerFailures.length) throw ownerFailures.length === 1 ? ownerFailures[0] : new AggregateError(ownerFailures, `${ownerFailures.length} owner claim directories could not be swept`);
    }
    return { swept, alive };
  }

  // ---- MCP tool surface ----

  getTools(): Tool[] {
    return [
      {
        name: "claim_acquire",
        description:
          "Acquire an exclusive resource claim. Use when an agent needs to lock a resource for exclusive use (file, task, dataset). Returns the claim or error if already held.",
        inputSchema: {
          type: "object" as const,
          properties: {
            resource: {
              type: "string",
              description: "Arbitrary resource identifier (e.g. 'file:/abs/path' or 'agent:task-id')",
            },
            agentId: {
              type: "string",
              description: "Identifier of the agent acquiring the claim",
            },
            ttlMs: {
              type: "number",
              description: "Time-to-live in milliseconds (default 30000)",
              default: DEFAULT_TTL_MS,
            },
          },
          required: ["resource", "agentId"],
        },
        annotations: {
          title: "Acquire Resource Claim",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
      } as Tool,
      {
        name: "claim_release",
        description:
          "Release a resource claim held by an agent. Idempotent -- returns false if claim not found or not owned.",
        inputSchema: {
          type: "object" as const,
          properties: {
            resource: {
              type: "string",
              description: "Resource identifier that was used to acquire the claim",
            },
            agentId: {
              type: "string",
              description: "Identifier of the agent that owns the claim",
            },
          },
          required: ["resource", "agentId"],
        },
        annotations: {
          title: "Release Resource Claim",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      } as Tool,
      {
        name: "claim_list",
        description:
          "List all active resource claims. Read-only. Returns array of claims with staleness info (expired, processDead).",
        inputSchema: {
          type: "object" as const,
          properties: {},
          required: [],
        },
        annotations: {
          title: "List Resource Claims",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      } as Tool,
      {
        name: "claim_sweep",
        description:
          "Sweep and remove expired or dead-process claims. Destructive. Returns count of swept vs alive claims.",
        inputSchema: {
          type: "object" as const,
          properties: {},
          required: [],
        },
        annotations: {
          title: "Sweep Stale Claims",
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: true,
          openWorldHint: false,
        },
      } as Tool,
    ];
  }

  isClaimTool(name: string): boolean {
    return (
      name === "claim_acquire" ||
      name === "claim_release" ||
      name === "claim_list" ||
      name === "claim_sweep"
    );
  }

  async handleToolCall(toolName: string, args: any): Promise<any> {
    try {
      if (toolName === "claim_acquire") {
        const resource: string = args?.resource;
        const agentId: string = args?.agentId;
        const ttlMs: number | undefined = typeof args?.ttlMs === "number" ? args.ttlMs : undefined;
        if (!resource || typeof resource !== "string") {
          return { isError: true, content: [{ type: "text", text: "Missing required argument: resource" }] };
        }
        if (!agentId || typeof agentId !== "string") {
          return { isError: true, content: [{ type: "text", text: "Missing required argument: agentId" }] };
        }
        const claim = await this.acquire(resource, agentId, ttlMs ?? DEFAULT_TTL_MS);
        return { content: [{ type: "text", text: JSON.stringify(claim, null, 2) }] };
      }

      if (toolName === "claim_release") {
        const resource: string = args?.resource;
        const agentId: string = args?.agentId;
        if (!resource || typeof resource !== "string") {
          return { isError: true, content: [{ type: "text", text: "Missing required argument: resource" }] };
        }
        if (!agentId || typeof agentId !== "string") {
          return { isError: true, content: [{ type: "text", text: "Missing required argument: agentId" }] };
        }
        const released = await this.release(resource, agentId);
        return { content: [{ type: "text", text: JSON.stringify({ released }, null, 2) }] };
      }

      if (toolName === "claim_list") {
        const claims = await this.list();
        return { content: [{ type: "text", text: JSON.stringify({ claims }, null, 2) }] };
      }

      if (toolName === "claim_sweep") {
        const result = await this.sweep();
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }

      return null;
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: err?.message || String(err) }],
      };
    }
  }
}
// @AI:NAV[END:class-claimsmanager]
