import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import { getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { createWindowsProcessJob } from "./WindowsProcessSandbox";

/**
 * Stdio client transport whose child server (and everything it spawns) dies with the transport and with this process.
 * Same design as FleetManager's agents, one mechanism on both OSes: the child runs under SandboxProcessSupervisor
 * (`mode: "stdio-proxy"`), which inherits the transport's stdin/stdout so JSON-RPC flows straight to the server.
 *  - win32: one Job Object (KILL_ON_JOB_CLOSE) per transport, assigned BEFORE the start message, so the server and every
 *    descendant (powershell, cmd/npx shims, uvx launchers) is born inside it. close()/exit/server crash all end the job.
 *    No koffi/Job = fail closed (an uncontained server could outlive us).
 *  - POSIX: the supervisor is detached (pgid == pid) and leads the group; close() signals the group (SIGTERM, which the
 *    supervisor does not act on while this process is connected, so the server gets its grace window, then SIGKILL); a
 *    vanished parent is seen by the supervisor as an IPC disconnect, which group-kills.
 * close() = end stdin (the MCP stop request), wait `graceMs`, then terminate; the tree is always reaped at the end, so a
 * descendant that ignores EOF and outlives its parent is still killed. `pid` is the SERVER's pid (announced by the
 * supervisor), as the SDK's StdioClientTransport reports.
 */
export interface ContainedStdioParams {
  command: string;
  args?: string[];
  env: Record<string, string | undefined>;
  cwd?: string;
}

export interface ContainedJob { assign(pid: number): void; terminateAndClose(): void }

/** Injection seams; production passes nothing. Tests inject platform/job/spawn/kill fakes. */
export interface ContainedStdioDeps {
  platform?: NodeJS.Platform;
  jobFactory?: () => ContainedJob;
  spawnFn?: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
  killFn?: (pid: number, signal: NodeJS.Signals) => void;
  supervisorPath?: string;
  /** Wait after stdin EOF (and again after SIGTERM on POSIX) before escalating. Default 1500: two phases fit ProxyManager.stopAll's 4500 ms bound. */
  graceMs?: number;
}

const delay = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms).unref(); });

/** The compiled supervisor next to this file; when this module runs from TypeScript source (vitest, ts-node) only dist/ has the .js. */
export function resolveSupervisorPath(dir: string = __dirname, exists: (file: string) => boolean = (file) => fs.existsSync(file)): string {
  const sibling = path.join(dir, "SandboxProcessSupervisor.js");
  return exists(sibling) ? sibling : path.join(dir, "..", "dist", "SandboxProcessSupervisor.js");
}

export class ContainedStdioTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  sessionId?: string;

  readonly containment: "job" | "group";
  private child?: ChildProcess;
  private job?: ContainedJob;
  private serverPid: number | null = null;
  private readonly readBuffer = new ReadBuffer();
  private exited = false;
  private finished = false;
  private groupKilled = false;
  private containmentError?: Error;
  private closing?: Promise<void>;
  private closeRequested = false;
  private closeInFlight = false;
  private closeFailure?: Error;
  private readonly platform: NodeJS.Platform;
  private readonly jobFactory: () => ContainedJob;
  private readonly spawnFn: NonNullable<ContainedStdioDeps["spawnFn"]>;
  private readonly killFn: NonNullable<ContainedStdioDeps["killFn"]>;
  private readonly supervisorPath: string;
  private readonly graceMs: number;

  constructor(private readonly params: ContainedStdioParams, deps: ContainedStdioDeps = {}) {
    this.platform = deps.platform ?? process.platform;
    this.jobFactory = deps.jobFactory ?? createWindowsProcessJob;
    this.spawnFn = deps.spawnFn ?? spawn;
    this.killFn = deps.killFn ?? ((pid, signal) => { process.kill(pid, signal); });
    this.supervisorPath = deps.supervisorPath ?? resolveSupervisorPath();
    this.graceMs = deps.graceMs ?? 1500;
    this.containment = this.platform === "win32" ? "job" : "group";
  }

  /** Diagnostic server pid, never live authority after supervisor exit or close. */
  get pid(): number | null { return this.child && !this.exited && !this.closeRequested ? this.serverPid : null; }
  /** pid of the containment supervisor that owns the server's tree. */
  get supervisorPid(): number | null { return this.child?.pid ?? null; }

  async start(): Promise<void> {
    if (this.child) throw new Error("ContainedStdioTransport already started!");
    const win = this.platform === "win32";
    if (win) {
      try {
        this.job = this.jobFactory();
      } catch (error: any) {
        throw new Error(`Windows Job Object containment is unavailable (${error?.message ?? String(error)}); refusing to start an uncontained child server`);
      }
    }
    const env: Record<string, string> = { ...getDefaultEnvironment() };
    for (const [key, value] of Object.entries(this.params.env)) if (typeof value === "string") env[key] = value;
    let child: ChildProcess;
    try {
      child = this.spawnFn(process.execPath, [this.supervisorPath], {
        cwd: this.params.cwd,
        // The supervisor keeps this process's environment; the server's own env travels in the start message.
        // POSIX: own process group (pgid == pid) so the whole tree can be signalled. win32: the job is the group.
        detached: !win,
        stdio: ["pipe", "pipe", "inherit", "ipc"],
        windowsHide: true,
        shell: false,
      });
    } catch (error) {
      this.endTree();
      throw error;
    }
    this.child = child;

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const fail = (error: Error) => {
        if (settled) { this.onerror?.(error); return; }
        settled = true;
        this.endTree();
        try { child.kill("SIGKILL"); } catch { /* already gone */ }
        reject(error);
      };
      // Kept for the life of the child: a later 'error' (failed IPC write, failed kill) must not crash the server.
      child.on("error", (error) => fail(error));
      child.once("spawn", () => {
        try {
          if (typeof child.pid !== "number") throw new Error("child server supervisor has no pid");
          // Assign BEFORE the start message: nothing the server spawns can predate the job.
          this.job?.assign(child.pid);
          child.send({ type: "start", mode: "stdio-proxy", command: this.params.command, args: this.params.args ?? [], env }, (error) => {
            if (error) fail(error);
          });
        } catch (error: any) {
          fail(error instanceof Error ? error : new Error(String(error)));
        }
      });
      child.on("message", (message: unknown) => {
        const m = message as { type?: unknown; pid?: unknown } | null;
        if (m?.type === "sandbox-started" && typeof m.pid === "number") {
          this.serverPid = m.pid;
          if (!settled) { settled = true; resolve(); }
        }
      });
      child.once("exit", (_code, signal) => {
        this.exited = true;
        this.serverPid = null;
        if (!settled) fail(new Error("child server failed to start (its supervisor exited before the server did)"));
        // The server is gone; whatever it left behind goes with it. POSIX: a supervisor that exits by itself already
        // group-killed, but one that died of a signal (the group SIGTERM of close(), an external kill) did not, so its
        // server and descendants are still running in the group.
        if (win || signal) this.endTree();
        // A descendant holding the pipes open must not keep the transport open forever.
        setTimeout(() => this.finish(), 250).unref();
      });
      child.once("close", () => this.finish());
      child.stdin?.on("error", (error) => this.onerror?.(error));
      child.stdout?.on("error", (error) => this.onerror?.(error));
      child.stdout?.on("data", (chunk: Buffer) => {
        try {
          this.readBuffer.append(chunk);
          this.processReadBuffer();
        } catch (error: any) {
          this.onerror?.(error);
          this.close().catch(() => { /* already closing */ });
        }
      });
    });
  }

  private processReadBuffer(): void {
    while (true) {
      try {
        const message = this.readBuffer.readMessage();
        if (message === null) break;
        this.onmessage?.(message);
      } catch (error: any) {
        this.onerror?.(error);
      }
    }
  }

  private finish(): void {
    if (this.finished) return;
    this.finished = true;
    this.onclose?.();
  }

  /** Kill the whole tree now: win32 terminate + close the Job, POSIX SIGKILL to the supervisor's group. Never throws. */
  private endTree(): void {
    if (this.platform === "win32") {
      const job = this.job;
      if (!job) return;
      try {
        job.terminateAndClose();
        this.job = undefined;
        this.containmentError = undefined;
      } catch (error) {
        // Keep the native ownership handle available; a numeric PID is not a safe substitute.
        this.containmentError = error instanceof Error ? error : new Error(String(error));
      }
      return;
    }
    const pid = this.child?.pid;
    // One group SIGKILL per transport: once the group is gone its id could be reused, so never signal it twice.
    if (typeof pid !== "number" || this.groupKilled) return;
    this.groupKilled = true;
    try { this.killFn(-pid, "SIGKILL"); } catch (error: any) {
      if (error?.code !== "ESRCH") this.containmentError = error instanceof Error ? error : new Error(String(error));
    }
  }

  close(): Promise<void> {
    if (this.closeInFlight || (this.closing && !this.closeFailure)) return this.closing!;
    this.closeRequested = true;
    this.closeInFlight = true;
    this.closeFailure = undefined;
    // The SDK fire-and-forgets close after initialization errors. Its transport
    // close must settle; the owner observes failures through closeOwned below.
    this.closing = Promise.resolve().then(async () => {
      try {
        const child = this.child;
        if (child && !this.exited) {
          const exited = new Promise<void>((resolve) => { child.once("exit", () => resolve()); });
          try { child.stdin?.end(); } catch { /* ignore */ }
          // EOF is the cooperative stop request; escalate only if the server ignores it.
          await Promise.race([exited, delay(this.graceMs)]);
          let termed = false;
          if (!this.exited && this.platform !== "win32" && typeof child.pid === "number") {
            termed = true;
            try { this.killFn(-child.pid, "SIGTERM"); } catch { /* group gone */ }
            await Promise.race([exited, delay(this.graceMs)]);
          }
          // Always reap the tree: a descendant that ignored EOF can outlive a server that exited cleanly. The group SIGTERM
          // does not kill the supervisor while we are connected (it forwards it to the server and arms a fallback longer
          // than graceMs), so a server that handles SIGTERM finishes inside the window; one that ignores it keeps running
          // until this SIGKILL.
          if (this.platform === "win32" || termed || !this.exited) this.endTree();
          if (!this.exited) await Promise.race([exited, delay(2000)]);
        } else if (child && this.platform === "win32") {
          this.endTree();
        }
        this.readBuffer.clear();
        if (this.containmentError) throw this.containmentError;
        if (child && !this.exited) throw new Error("Contained supervisor did not exit after shutdown");
      } catch (error) {
        this.closeFailure = error instanceof Error ? error : new Error(String(error));
      } finally {
        this.closeInFlight = false;
      }
    });
    return this.closing;
  }

  /** Strict owner cleanup; failed native ownership is retained for a later attempt. */
  async closeOwned(): Promise<void> {
    await this.close();
    const failure = this.closeFailure ?? this.containmentError;
    if (failure) throw failure;
    if (this.child && !this.exited) throw new Error("Contained supervisor did not exit after shutdown");
  }

  async send(message: JSONRPCMessage): Promise<void> {
    const stdin = this.child?.stdin;
    if (!stdin || this.closeRequested || this.exited) throw new Error("Not connected");
    if (stdin.write(serializeMessage(message))) return;
    await new Promise<void>((resolve) => { stdin.once("drain", resolve); stdin.once("close", resolve); });
  }
}
