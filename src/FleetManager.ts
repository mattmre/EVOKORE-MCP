// @AI:NAV[SEC:imports] imports and types
import { spawn as nodeSpawn, ChildProcess } from "child_process";
import { closeSync } from "node:fs";
import path from "path";
import { Tool } from "@modelcontextprotocol/sdk/types.js";
import { findExecutable, describeMissingCommand } from "./utils/findExecutable";
import { createWindowsProcessJob } from "./WindowsProcessSandbox";
import { getProcessStart, isSameProcessAlive } from "./ownedLock";
// @AI:NAV[END:imports]

// @AI:NAV[SEC:types] FleetEntry, FleetStatus types
export type FleetStatus = "running" | "claimed" | "released";

export interface FleetEntry {
  /** pid of the containment supervisor (the payload is its child; on POSIX the supervisor leads the group). */
  pid: number;
  pgid?: number;
  /** Start token of `pid` read right after spawn (scripts/lib/process-identity.js); undefined when unreadable. */
  processStart?: string;
  resource?: string;
  status: FleetStatus;
  spawnedAt: number;
  ownerScope?: string;
}

export interface FleetEntryWithId extends FleetEntry {
  agentId: string;
  alive: boolean;
  /** Payload exit code once the supervisor reported it (1 also means "payload failed to start"). */
  exitCode?: number | null;
  /** Last containment cleanup failure, even when the supervisor has already exited. */
  cleanupError?: string;
}

type ToolResult = {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
};

/** The Windows Job Object surface FleetManager needs (createWindowsProcessJob, or a fake in tests). */
export interface FleetJob {
  assign(pid: number): void;
  terminateAndClose(): void;
}

/** Linux pidfd primitives. signal must address the held kernel object, never resolve the numeric PID again. */
export interface FleetPosixNative {
  open(pid: number): number;
  signal(fd: number, signal: number, flags: number): void;
  close(fd: number): void;
}

interface FleetGroup { terminateAndClose(): void }

let linuxPidfds: FleetPosixNative | undefined;
function linuxGroupNative(): FleetPosixNative {
  if (!linuxPidfds) {
    const koffi = require("koffi") as typeof import("koffi");
    const libc = koffi.load(null);
    const open = libc.func("int pidfd_open(int pid, uint32_t flags)");
    const signal = libc.func("int pidfd_send_signal(int fd, int signal, const void *info, uint32_t flags)");
    const failure = (operation: string) => {
      const errno = koffi.errno();
      return Object.assign(new Error(`Linux fleet ${operation} failed (errno ${errno}); group pidfds require Linux >= 6.9 and libc pidfd support`),
        { code: errno === 3 ? "ESRCH" : errno === 1 ? "EPERM" : `ERRNO_${errno}` });
    };
    linuxPidfds = {
      open(pid) { const fd = open(pid, 0); if (fd < 0) throw failure("pidfd_open"); return fd; },
      signal(fd, sig, flags) { if (signal(fd, sig, null, flags) < 0) throw failure("pidfd_send_signal"); },
      close: closeSync,
    };
  }
  return linuxPidfds;
}

/**
 * PIDFD_SIGNAL_PROCESS_GROUP (Linux >= 6.9) targets the original struct pid's PGID task list, even after the leader
 * was reaped. A surviving member keeps that group identity alive. Once it is empty the old pidfd returns ESRCH;
 * recycling the same number creates a DIFFERENT struct pid and cannot redirect this capability. Checking /proc
 * tokens and then kill(-pgid) cannot provide this guarantee: the group can disappear between the check and signal.
 */
function bindPosixGroup(pid: number, native: FleetPosixNative): FleetGroup {
  const fd = native.open(pid);
  // Probe the flag before starting the payload. EINVAL/ENOSYS must fail closed, never fall back to a numeric kill.
  try { native.signal(fd, 0, 4); }
  catch (error) { native.close(fd); throw error; }
  let retired = false;
  return { terminateAndClose() {
    if (retired) return;
    try { native.signal(fd, 9, 4); }
    catch (error: any) { if (error?.code !== "ESRCH") throw error; }
    // Retire before close (and before any later exit/release/sweep). Never retry close against a recycled fd.
    retired = true;
    native.close(fd);
  } };
}

/** Injection seams. Production passes nothing; tests inject spawn/job/kill/platform fakes. */
export interface FleetDeps {
  spawn?: typeof nodeSpawn;
  jobFactory?: () => FleetJob;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** Legacy fake group-kill seam. Supplying this opts into simulated containment; production uses held pidfds. */
  kill?: (pid: number, signal: NodeJS.Signals) => void;
  /** Inject kernel pidfd operations, including identity reuse, without loading native bindings. */
  posix?: FleetPosixNative;
  find?: (command: string, env: NodeJS.ProcessEnv) => string | null;
  supervisorPath?: string;
  /** How long release/stop wait for the supervisor to be gone after the kill. Default 5000. */
  killWaitMs?: number;
}

/** What stop()/release report: the entry survived only if its kill failed. */
export interface FleetStopResult {
  released: number;
  failures: string[];
}

interface Handle {
  child: ChildProcess;
  job?: FleetJob;
  group?: FleetGroup;
  exited: Promise<void>;
  hasExited: boolean;
  exitCode?: number | null;
  /** win32: the Job was terminated and closed (by release/stop or by the agent's own exit); never closed twice. */
  jobClosed?: boolean;
  cleanupError?: string;
}
// @AI:NAV[END:types]

// @AI:NAV[SEC:liveness] Process liveness probe
/**
 * Returns true if the PID appears to be a live process. Uses signal 0
 * which performs the permission check without actually sending a signal.
 * ESRCH means "no such process"; any other error (e.g. EPERM) still
 * indicates a live process we just cannot signal.
 */
function isAlive(pid: number, processStart?: string): boolean {
  // WP-K: pid + start token, so a recycled pid is reported as gone. No token (unreadable at spawn) -> pid check alone.
  return isSameProcessAlive(pid, processStart ?? null);
}
// @AI:NAV[END:liveness]

// @AI:NAV[SEC:panel-concurrency] Wave 0d-f panel concurrency cap
/**
 * Wave 0d-f — resolve the panel concurrency cap.
 *
 * Defaults to 5 concurrent in-flight `fleet_spawn` operations. Operators
 * can override via EVOKORE_PANEL_MAX_CONCURRENCY, clamped to [1, 50].
 * Non-numeric / out-of-range values fall back to the default rather
 * than silently disabling the cap.
 */
export function resolvePanelMaxConcurrency(): number {
  const raw = parseInt(process.env.EVOKORE_PANEL_MAX_CONCURRENCY || "", 10);
  if (!Number.isFinite(raw)) return 5;
  if (raw < 1) return 1;
  if (raw > 50) return 50;
  return raw;
}
// @AI:NAV[END:panel-concurrency]

// @AI:NAV[SEC:exit-sweep] synchronous last-resort sweep
// ONE process 'exit' listener for every manager (a listener per manager would trip MaxListeners). The server's own
// shutdown awaits stop(); this only covers an exit that skipped it (process.exit elsewhere, uncaught error).
const liveManagers = new Set<FleetManager>();
let sweepInstalled = false;
function trackManager(manager: FleetManager): void {
  liveManagers.add(manager);
  if (sweepInstalled) return;
  sweepInstalled = true;
  process.on("exit", () => { for (const live of liveManagers) live.sweepSync(); });
}
// @AI:NAV[END:exit-sweep]

// @AI:NAV[SEC:class] FleetManager class
/**
 * FleetManager tracks spawned child processes (agents/workers) and
 * exposes fleet_* MCP tools for spawning, claiming resources, releasing
 * (kill-tree), and querying fleet status.
 *
 * Containment (same design on both OSes): every agent runs under SandboxProcessSupervisor, started over private IPC.
 *  - win32: one Job Object per agent (KILL_ON_JOB_CLOSE), assigned BEFORE the start message, so the payload and all of
 *    its descendants are in the job. Release/stop = job.terminateAndClose(). koffi missing = fail closed (no spawn).
 *  - Linux >= 6.9: a detached supervisor (pgid == pid) owns the payload group. A pidfd bound before payload start
 *    safely signals that original group on release/stop/sweep AND supervisor exit, even after the leader is gone.
 *    Other POSIX hosts / missing native group support fail closed before payload start. If the server dies without
 *    cleanup, the supervisor sees the IPC disconnect and kills its own group.
 * Agents die with the server (X8): stop() on shutdown, an 'exit' sweep, and the job/disconnect fallbacks above.
 *
 * Identifiers are monotonically increasing `FA-NNN` strings.
 */
export class FleetManager {
  private agents: Map<string, FleetEntry> = new Map();
  private handles: Map<string, Handle> = new Map();
  private nextId = 1;
  private started = false;
  /** Bumped by stop(): a spawn that straddles a stop must not register an agent into the cleared fleet. */
  private generation = 0;

  private readonly spawnFn: typeof nodeSpawn;
  private readonly jobFactory: () => FleetJob;
  private readonly platform: NodeJS.Platform;
  private readonly env: NodeJS.ProcessEnv;
  private readonly injectedKill?: FleetDeps["kill"];
  private readonly posix?: FleetPosixNative;
  private readonly find: (command: string, env: NodeJS.ProcessEnv) => string | null;
  private readonly supervisorPath: string;
  private readonly killWaitMs: number;

  // Wave 0d-f — concurrency cap state.
  // `inFlight` counts agents whose spawn slot has been acquired but not
  // yet released. `pendingSpawnQueue` holds resolvers for spawn requests
  // currently blocked on the semaphore — drained FIFO by
  // `releaseSpawnSlot()`. `slotHolders` tracks which agentIds have an
  // outstanding slot so we can guarantee exactly-once release on
  // fleet_release / stop().
  private maxConcurrency: number = resolvePanelMaxConcurrency();
  private inFlight: number = 0;
  private pendingSpawnQueue: Array<() => void> = [];
  private slotHolders: Set<string> = new Set();

  constructor(deps: FleetDeps = {}) {
    this.spawnFn = deps.spawn ?? nodeSpawn;
    this.platform = deps.platform ?? process.platform;
    this.jobFactory = deps.jobFactory ?? createWindowsProcessJob;
    this.env = deps.env ?? process.env;
    this.injectedKill = deps.kill;
    this.posix = deps.posix;
    this.find = deps.find ?? ((command, env) => findExecutable(command, env, { platform: this.platform }));
    this.supervisorPath = deps.supervisorPath ?? path.join(__dirname, "SandboxProcessSupervisor.js");
    this.killWaitMs = deps.killWaitMs ?? 5000;
  }

  /** Reserved for future lifecycle work (e.g. sweeper, reaper). */
  start(): void {
    this.started = true;
  }

  /**
   * Kill every non-released fleet member, await each kill, and clear the map. Counters, the spawn queue and the
   * slot holders are reset synchronously first, so callers (and a racing spawn) never see a half-stopped fleet.
   * A kill that fails is reported, never swallowed.
   */
  async stop(): Promise<FleetStopResult> {
    this.generation++;
    const doomed: Array<{ id: string; entry: FleetEntry }> = [];
    for (const [id, entry] of this.agents) {
      if (entry.status === "released") continue;
      doomed.push({ id, entry });
      entry.status = "released";
    }
    this.agents.clear();
    this.started = false;
    // Wave 0d-f — drain any spawn requests that were still queued so
    // their callers do not deadlock waiting on a slot.
    const drained = this.pendingSpawnQueue.splice(0);
    for (const resolve of drained) {
      try {
        resolve();
      } catch {
        /* ignore */
      }
    }
    this.inFlight = 0;
    this.slotHolders.clear();
    const results = await Promise.all(doomed.map(async ({ id, entry }) => ({ id, entry, outcome: await this.terminate(id, entry) })));
    const failures: string[] = [];
    for (const { id, entry, outcome } of results) {
      if (outcome.killed) this.forget(id);
      else failures.push(`${id} (pid ${entry.pid}): ${outcome.error}`);
    }
    return { released: results.length - failures.length, failures };
  }

  /** Synchronous kill of everything still held; only for the process 'exit' event, where nothing can be awaited. */
  sweepSync(): void {
    for (const handle of this.handles.values()) {
      try {
        this.cleanupContainment(handle);
      } catch {
        /* exiting anyway; a vanished group is the expected case */
      }
    }
  }

  /**
   * Wave 0d-f — diagnostic snapshot of the concurrency state. Exposed
   * for tests + future ops surfaces. Does not mutate.
   */
  getConcurrencyState(): {
    max: number;
    inFlight: number;
    queued: number;
  } {
    return {
      max: this.maxConcurrency,
      inFlight: this.inFlight,
      queued: this.pendingSpawnQueue.length
    };
  }

  /**
   * Wave 0d-f — test-only override for the concurrency cap. Production
   * code reads `EVOKORE_PANEL_MAX_CONCURRENCY` at construction time and
   * does not mutate the cap at runtime. Tests use this to drive
   * deterministic semaphore behavior without touching env vars.
   */
  setMaxConcurrencyForTests(cap: number): void {
    if (typeof cap !== "number" || !Number.isFinite(cap) || cap < 1) return;
    this.maxConcurrency = Math.min(50, Math.floor(cap));
    // Drain any waiters that the new (possibly larger) cap allows.
    while (
      this.inFlight < this.maxConcurrency &&
      this.pendingSpawnQueue.length > 0
    ) {
      const resolve = this.pendingSpawnQueue.shift()!;
      this.inFlight++;
      resolve();
    }
  }

  /**
   * Wave 0d-f — acquire a spawn slot. Resolves immediately when
   * `inFlight < maxConcurrency`, otherwise queues a resolver that will
   * fire FIFO once a slot is freed by `releaseSpawnSlot()`.
   */
  private acquireSpawnSlot(): Promise<void> {
    if (this.inFlight < this.maxConcurrency) {
      this.inFlight++;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.pendingSpawnQueue.push(() => {
        // inFlight is incremented here (not by the caller) so the
        // semaphore stays accurate even if the awaiter races with stop().
        resolve();
      });
    });
  }

  /**
   * Wave 0d-f — release a spawn slot. Called once per `fleet_release`
   * (or once per spawn-failure path). Drains the next waiter FIFO when
   * the cap allows.
   */
  private releaseSpawnSlot(): void {
    if (this.inFlight > 0) this.inFlight--;
    if (
      this.inFlight < this.maxConcurrency &&
      this.pendingSpawnQueue.length > 0
    ) {
      const resolve = this.pendingSpawnQueue.shift()!;
      this.inFlight++;
      resolve();
    }
  }

  /** Test / introspection helper: snapshot of the internal map. */
  getAgents(): Map<string, FleetEntry> {
    return this.agents;
  }

  private nextAgentId(): string {
    const id = `FA-${String(this.nextId).padStart(3, "0")}`;
    this.nextId += 1;
    return id;
  }

  private forget(agentId: string): void {
    this.handles.delete(agentId);
    if (this.handles.size === 0) liveManagers.delete(this);
  }

  private cleanupContainment(handle: Handle): void {
    try {
      if (this.platform === "win32") {
        if (!handle.job) throw new Error("no Job Object recorded for this agent");
        if (!handle.jobClosed) { handle.job.terminateAndClose(); handle.jobClosed = true; }
      } else {
        if (!handle.group) throw new Error("no bound process group recorded for this agent");
        handle.group.terminateAndClose();
      }
      handle.cleanupError = undefined;
    } catch (error: any) {
      handle.cleanupError = `${error?.code ? `${error.code} ` : ""}${error?.message ?? String(error)}`;
      throw error;
    }
  }

  private bindGroup(pid: number): FleetGroup {
    if (this.posix) return bindPosixGroup(pid, this.posix);
    if (this.injectedKill) {
      // Preserve the existing fake-spawn/kill tests on every host. No production numeric-PGID fallback exists.
      const kill = this.injectedKill;
      let retired = false;
      return { terminateAndClose() {
        if (retired) return;
        try { kill(-pid, "SIGKILL"); }
        catch (error: any) { if (error?.code !== "ESRCH") throw error; }
        retired = true;
      } };
    }
    if (this.platform !== "linux") throw new Error("safe fleet group containment requires Linux >= 6.9 pidfds; unsupported POSIX platform");
    return bindPosixGroup(pid, linuxGroupNative());
  }

  /**
   * Kill one agent's whole tree and wait until its supervisor is gone. Never throws: `{killed:false, error}` means
   * the tree may still be running and the caller must not mark the agent released.
   */
  private async terminate(agentId: string, entry: FleetEntry): Promise<{ killed: boolean; error?: string }> {
    const handle = this.handles.get(agentId);
    if (!handle) return { killed: true };
    try {
      this.cleanupContainment(handle);
    } catch (err: any) {
      return { killed: false, error: `kill failed: ${err?.code ? `${err.code} ` : ""}${err?.message ?? String(err)}` };
    }
    let timer: NodeJS.Timeout | undefined;
    const gone = await Promise.race([
      handle.exited.then(() => true),
      new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), this.killWaitMs); }),
    ]);
    if (timer) clearTimeout(timer);
    if (gone || !isAlive(entry.pid, entry.processStart)) return { killed: true };
    return { killed: false, error: `pid ${entry.pid} still running ${this.killWaitMs} ms after kill` };
  }

  /** Close a job whose spawn never completed; a failure here is appended to the reason, not hidden. */
  private closeJob(job: FleetJob | undefined): string {
    if (!job) return "";
    try {
      job.terminateAndClose();
      return "";
    } catch (err: any) {
      return `; job cleanup also failed: ${err?.message ?? String(err)}`;
    }
  }

  /**
   * The single spawn implementation: containment first, then the payload. Returns the live handle, or the error
   * result with the slot already released.
   */
  private async spawnContained(exe: string, args: string[], generation: number): Promise<{ handle: Handle; pid: number } | ToolResult> {
    const win = this.platform === "win32";
    // A slot taken before a stop() was already zeroed by it; releasing again would steal a newer holder's slot.
    const giveBackSlot = () => { if (generation === this.generation) this.releaseSpawnSlot(); };
    let job: FleetJob | undefined;
    if (win) {
      try {
        job = this.jobFactory();
      } catch (err: any) {
        // Fail closed: an uncontained agent could outlive the server.
        giveBackSlot();
        return errorResult(`spawn failed: Windows Job Object containment is unavailable (${err?.message ?? String(err)}); refusing to start an uncontained agent`);
      }
    }
    let child: ChildProcess;
    try {
      child = this.spawnFn(process.execPath, [this.supervisorPath], {
        // POSIX: own process group (pgid == pid) so the whole tree can be signalled. win32: the job is the group.
        detached: !win,
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        windowsHide: true,
        shell: false,
        env: this.env,
      });
    } catch (err: any) {
      const extra = this.closeJob(job);
      giveBackSlot();
      return errorResult(`spawn failed: ${err?.code ?? err?.message ?? String(err)}${extra}`);
    }
    const handle: Handle = { child, job, hasExited: false, exited: undefined as unknown as Promise<void> };
    // Listeners first: an 'error' with no listener would crash the server, and a pid check before 'spawn' proves nothing.
    handle.exited = new Promise<void>((resolve) => {
      child.once("exit", (code: number | null) => {
        handle.hasExited = true; if (handle.exitCode === undefined) handle.exitCode = code;
        // SIGKILL of just the supervisor bypasses its endGroup handler. The original group's pidfd remains valid
        // for surviving members; keep public status, but retire signal authority as soon as cleanup succeeds.
        if (handle.job || handle.group) {
          try { this.cleanupContainment(handle); } catch { /* retained for release/stop retry and surfaced in status */ }
        }
        resolve();
      });
    });
    child.on("message", (message: unknown) => {
      const receipt = message as { type?: unknown; code?: unknown } | null;
      if (receipt?.type === "sandbox-exit" && typeof receipt.code === "number") handle.exitCode = receipt.code;
    });
    const starting = new Promise<{ error?: any }>((resolve) => {
      child.once("spawn", () => resolve({}));
      child.once("error", (error) => resolve({ error }));
    });
    // Synchronous, before yielding to the event loop: our direct child cannot yet have been reaped by libuv.
    // pidfd_open may bind a live process or our unreaped zombie, never a replacement PID. No payload has started.
    let groupError: unknown;
    if (!win && typeof child.pid === "number") {
      try { handle.group = this.bindGroup(child.pid); } catch (error) { groupError = error; }
    }
    const started = await starting;
    // Kept for the life of the child: a later 'error' (failed IPC write, failed kill) must not become an uncaught exception.
    child.on("error", () => { /* surfaced through exit/status; nothing to do here */ });
    const abort = async (reason: string): Promise<ToolResult> => {
      let extra = this.closeJob(job);
      if (!extra) handle.jobClosed = true;
      if (handle.group) {
        try { handle.group.terminateAndClose(); }
        catch (error: any) { extra += `; group cleanup also failed: ${error?.message ?? String(error)}`; }
      }
      if (!handle.hasExited) {
        try { child.kill("SIGKILL"); } catch { /* already gone */ }
      }
      giveBackSlot();
      return errorResult(`${reason}${extra}`);
    };
    if (started.error) return abort(`spawn failed: ${started.error?.code ?? started.error?.message ?? String(started.error)}`);
    if (typeof child.pid !== "number") return abort("spawn failed: no pid");
    if (groupError) return abort(`spawn failed: process-group containment unavailable (${(groupError as Error).message}); refusing to start an uncontained agent`);
    if (win) {
      try {
        job!.assign(child.pid);
      } catch (err: any) {
        return abort(`spawn failed: could not assign the agent to its Job Object (${err?.message ?? String(err)})`);
      }
    }
    try {
      await new Promise<void>((resolve, reject) => {
        child.send({ type: "start", command: exe, args }, (error: Error | null) => (error ? reject(error) : resolve()));
      });
    } catch (err: any) {
      return abort(`spawn failed: could not send the start message (${err?.code ?? err?.message ?? String(err)})`);
    }
    // The agent must not keep the server alive, and neither may its IPC channel.
    try { child.unref(); } catch { /* ignore */ }
    try { (child as any).channel?.unref?.(); } catch { /* ignore */ }
    return { handle, pid: child.pid };
  }

  // ---- MCP tool surface ----

  getTools(): Tool[] {
    return [
      {
        name: "fleet_spawn",
        description:
          "Spawn a child process and register it in the fleet. Returns an agentId (FA-NNN) and the pid of its supervisor. Requires a Job Object on Windows, or Linux >= 6.9 and native process-group pidfd support. Unsupported containment fails before payload start. Windows needs an .exe/.com command (not a .cmd/.bat shim).",
        inputSchema: {
          type: "object" as const,
          properties: {
            command: {
              type: "string",
              description: "Executable to spawn: an absolute path or a name found on PATH",
            },
            args: {
              type: "array",
              items: { type: "string" },
              description: "Arguments",
            },
            resource: {
              type: "string",
              description: "Resource to claim (optional)",
            },
          },
          required: ["command"],
        },
        annotations: {
          title: "Spawn Fleet Agent",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
      } as Tool,
      {
        name: "fleet_claim",
        description:
          "Associate a running fleet agent with a resource name and mark it claimed.",
        inputSchema: {
          type: "object" as const,
          properties: {
            agentId: { type: "string" },
            resource: { type: "string" },
          },
          required: ["agentId", "resource"],
        },
        annotations: {
          title: "Claim Fleet Resource",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
      } as Tool,
      {
        name: "fleet_release",
        description:
          "Kill a fleet agent's whole process tree, wait until it is gone, and mark it released. Terminates the agent's Job Object on Windows and signals its process group with SIGKILL on POSIX. A kill that fails is reported as an error and the agent stays unreleased.",
        inputSchema: {
          type: "object" as const,
          properties: {
            agentId: { type: "string" },
          },
          required: ["agentId"],
        },
        annotations: {
          title: "Release Fleet Agent",
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: false,
        },
      } as Tool,
      {
        name: "fleet_status",
        description:
          "Return the status and liveness of a single fleet agent (when agentId is provided) or of every registered agent.",
        inputSchema: {
          type: "object" as const,
          properties: {
            agentId: {
              type: "string",
              description: "If omitted, return all entries",
            },
          },
          required: [],
        },
        annotations: {
          title: "Fleet Status",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
      } as Tool,
    ];
  }

  isFleetTool(name: string): boolean {
    return (
      name === "fleet_spawn" ||
      name === "fleet_claim" ||
      name === "fleet_release" ||
      name === "fleet_status"
    );
  }

  async handleTool(
    toolName: string,
    args: Record<string, unknown>,
    ownerScope?: string
  ): Promise<ToolResult> {
    try {
      if (toolName === "fleet_spawn") return await this.handleSpawn(args, ownerScope);
      if (toolName === "fleet_claim") return this.handleClaim(args, ownerScope);
      if (toolName === "fleet_release") return await this.handleRelease(args, ownerScope);
      if (toolName === "fleet_status") return this.handleStatus(args, ownerScope);
      return errorResult(`Unknown fleet tool: ${toolName}`);
    } catch (err: any) {
      return errorResult(err?.message || String(err));
    }
  }

  private async handleSpawn(args: Record<string, unknown>, ownerScope?: string): Promise<ToolResult> {
    const command = args?.command;
    if (typeof command !== "string" || command.length === 0) {
      return errorResult("Missing required argument: command");
    }
    const rawArgs = args?.args;
    const childArgs = Array.isArray(rawArgs)
      ? rawArgs.filter((a) => typeof a === "string").map(String)
      : [];
    const resourceRaw = args?.resource;
    const resource =
      typeof resourceRaw === "string" && resourceRaw.length > 0
        ? resourceRaw
        : undefined;

    // Resolve to an absolute path before a slot is taken; never hand a bare name to a spawn.
    const exe = this.find(command, this.env);
    if (!exe) return errorResult(`spawn failed: ENOENT. ${describeMissingCommand(command, this.env, { platform: this.platform })}`);
    if (this.platform === "win32" && ![".exe", ".com"].includes(path.win32.extname(exe).toLowerCase())) {
      return errorResult(`spawn failed: '${exe}' is a ${path.win32.extname(exe) || "extensionless"} file; a Windows agent must be a native .exe/.com (a .cmd/.bat shim needs cmd.exe, which is never used). Pass the real executable, e.g. node.exe with the script as an argument.`);
    }

    // Wave 0d-f — acquire the spawn slot before spinning up a child.
    // This bounds the in-flight panel to `EVOKORE_PANEL_MAX_CONCURRENCY`
    // (default 5) and queues additional spawns FIFO.
    const generation = this.generation;
    await this.acquireSpawnSlot();
    // stop() ran while this call waited: it already reset the slot accounting, so there is nothing to release.
    if (generation !== this.generation) return errorResult("fleet manager stopped; agent not spawned");

    const spawned = await this.spawnContained(exe, childArgs, generation);
    if (!("handle" in spawned)) return spawned;
    const { handle, pid } = spawned;
    const win = this.platform === "win32";

    const agentId = this.nextAgentId();
    const entry: FleetEntry = {
      pid,
      // On POSIX the detached supervisor leads a new process group whose PGID equals its PID.
      pgid: win ? undefined : pid,
      processStart: getProcessStart(pid) ?? undefined,
      resource,
      status: resource ? "claimed" : "running",
      spawnedAt: Date.now(),
      ownerScope,
    };
    if (generation !== this.generation) {
      // stop() ran during the spawn: the fleet was cleared, so this agent would be invisible and unreleasable.
      this.agents.set(agentId, entry);
      this.handles.set(agentId, handle);
      const outcome = await this.terminate(agentId, entry);
      this.agents.delete(agentId);
      if (outcome.killed) this.forget(agentId);
      return errorResult(`fleet manager stopped during spawn; agent killed${outcome.killed ? "" : ` (kill failed: ${outcome.error})`}`);
    }
    this.agents.set(agentId, entry);
    this.handles.set(agentId, handle);
    trackManager(this);
    // Track the slot holder so fleet_release / stop() can release
    // exactly once per spawn even across error paths.
    this.slotHolders.add(agentId);

    return jsonResult({
      agentId,
      pid,
      status: entry.status,
      resource: entry.resource ?? null,
    });
  }

  private handleClaim(args: Record<string, unknown>, ownerScope?: string): ToolResult {
    const agentId = args?.agentId;
    const resource = args?.resource;
    if (typeof agentId !== "string" || agentId.length === 0) {
      return errorResult("Missing required argument: agentId");
    }
    if (typeof resource !== "string" || resource.length === 0) {
      return errorResult("Missing required argument: resource");
    }
    const entry = this.agents.get(agentId);
    if (!entry || entry.ownerScope !== ownerScope) {
      return errorResult(`Unknown agentId: ${agentId}`);
    }
    if (entry.status === "released") {
      return errorResult(`Cannot claim released agent: ${agentId}`);
    }
    entry.resource = resource;
    entry.status = "claimed";
    return jsonResult({ agentId, resource, status: "claimed" });
  }

  private async handleRelease(args: Record<string, unknown>, ownerScope?: string): Promise<ToolResult> {
    const agentId = args?.agentId;
    if (typeof agentId !== "string" || agentId.length === 0) {
      return errorResult("Missing required argument: agentId");
    }
    const entry = this.agents.get(agentId);
    if (!entry || entry.ownerScope !== ownerScope) {
      return errorResult(`Unknown agentId: ${agentId}`);
    }
    if (entry.status !== "released") {
      const outcome = await this.terminate(agentId, entry);
      // The tree may still be running: keep the entry (and its slot) so the caller can retry.
      if (!outcome.killed) return errorResult(`Failed to release ${agentId} (pid ${entry.pid}): ${outcome.error}`);
      this.forget(agentId);
    }
    entry.status = "released";
    const releasedResource = entry.resource;
    entry.resource = undefined;
    // Wave 0d-f — release the spawn slot exactly once. Tracking via
    // `slotHolders` guards against double-release on repeated
    // fleet_release calls for the same agentId.
    if (this.slotHolders.has(agentId)) {
      this.slotHolders.delete(agentId);
      this.releaseSpawnSlot();
    }
    return jsonResult({
      agentId,
      status: "released",
      resource: releasedResource ?? null,
    });
  }

  private handleStatus(args: Record<string, unknown>, ownerScope?: string): ToolResult {
    const agentIdRaw = args?.agentId;
    if (typeof agentIdRaw === "string" && agentIdRaw.length > 0) {
      const entry = this.agents.get(agentIdRaw);
      if (!entry || entry.ownerScope !== ownerScope) {
        return errorResult(`Unknown agentId: ${agentIdRaw}`);
      }
      return jsonResult(this.snapshot(agentIdRaw, entry));
    }
    const list: FleetEntryWithId[] = [];
    for (const [id, entry] of this.agents) {
      if (entry.ownerScope !== ownerScope) continue;
      list.push(this.snapshot(id, entry));
    }
    return jsonResult({ count: list.length, agents: list });
  }

  private snapshot(agentId: string, entry: FleetEntry): FleetEntryWithId {
    const handle = this.handles.get(agentId);
    return {
      agentId,
      pid: entry.pid,
      pgid: entry.pgid,
      resource: entry.resource,
      status: entry.status,
      spawnedAt: entry.spawnedAt,
      alive: entry.status === "released" ? false : handle?.hasExited ? false : isAlive(entry.pid, entry.processStart),
      ...(handle?.exitCode !== undefined ? { exitCode: handle.exitCode } : {}),
      ...(handle?.cleanupError ? { cleanupError: handle.cleanupError } : {}),
    };
  }
}
// @AI:NAV[END:class]

function jsonResult(payload: unknown): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
  };
}

function errorResult(message: string): ToolResult {
  return {
    isError: true,
    content: [{ type: "text", text: message }],
  };
}
