import { spawn } from "node:child_process";
import path from "node:path";
import { openCgroupScope, type CgroupScope } from "./cgroup";
import type { ContainmentPlan } from "./containment";

export interface PosixSandboxProcessOptions {
  cwd: string;
  env: Record<string, string>;
  timeout: number;
  maxOutputSize: number;
}

export interface PosixSandboxProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut: boolean;
  /** True when the supervisor set PR_SET_PDEATHSIG through koffi. */
  pdeathsig: boolean;
  /** Why PR_SET_PDEATHSIG is unavailable (Linux only: koffi or libc could not be loaded); absent otherwise. */
  pdeathsigError?: string;
  /** True when a delegated cgroup v2 scope also held the tree. */
  cgroup: boolean;
}

export interface PosixSandboxDeps {
  openScope?: () => CgroupScope | null;
  /** Path of the compiled supervisor. Defaults to dist/SandboxProcessSupervisor.js. */
  supervisorPath?: string;
  /** How long the supervisor may take to report ready before the run is failed. */
  readyTimeoutMs?: number;
}

function appendCapped(current: string, chunk: Buffer, max: number): string {
  if (current.length >= max) return current;
  const next = current + chunk.toString("utf8");
  return next.length > max ? next.slice(0, max) : next;
}

function killGroup(pid: number | undefined): void {
  if (!pid) return;
  try { process.kill(-pid, "SIGKILL"); } catch { try { process.kill(pid, "SIGKILL"); } catch { /* already exited */ } }
}

/**
 * POSIX sandbox runner. The payload is started by the same trusted supervisor the Windows path uses,
 * optionally inside a PID-namespace wrapper from detectContainmentTier():
 *
 *   owner -> [wrapper: bwrap | unshare] -> supervisor -> payload
 *
 * Every exit path ends with the group killed, the cgroup scope (when delegated) killed, and, in the
 * namespace tier, the namespace's init exiting and collapsing the namespace. Who is init differs:
 *   unshare   the supervisor itself (--fork child), so its exit takes every descendant down. unshare has no
 *             die-with-parent toward the owner (--kill-child covers only unshare's own child), so owner death
 *             reaches the supervisor by the IPC disconnect and, when koffi loads, PR_SET_PDEATHSIG (SIGKILL as PID 1).
 *   bwrap     bwrap's init is PID 1 and the supervisor is its child; --die-with-parent tears bwrap (and with it the
 *             namespace) down when the owner dies, and the supervisor also sees the IPC disconnect (PDEATHSIG is SIGTERM).
 *   pgroup    no namespace: an IPC disconnect (or a SIGTERM once the owner is gone) takes the supervisor's group down at once;
 *             a SIGTERM while the owner is still connected is forwarded to the live payload and the group is taken down only
 *             after SIGTERM_FALLBACK_MS (4 s) if it is still running (SandboxProcessSupervisor); the owner kills it on exit.
 * The supervisor's own group kill on owner death is therefore an extra, not the only, path in the namespace tiers.
 *
 * Relation to scripts/lib/run-tree.js (deviation, disclosed): this is the canonical POSIX runner for the sandbox
 * and the one run-tree.js's POSIX branch should converge on; it is a separate module because scripts/lib is not in
 * package.json "files" (dist ships, scripts/lib does not) and because the namespace wrapper and the supervisor
 * handshake have no equivalent there. Both use the same primitive (detached leader, kill(-pgid) SIGKILL).
 */
export function runPosixSandboxProcess(
  command: string,
  args: string[],
  options: PosixSandboxProcessOptions,
  plan: ContainmentPlan,
  deps: PosixSandboxDeps = {},
): Promise<PosixSandboxProcessResult> {
  const supervisor = deps.supervisorPath ?? path.resolve(__dirname, "..", "SandboxProcessSupervisor.js");
  const argv = [...plan.wrapper, process.execPath, supervisor];
  const scope = (deps.openScope ?? (() => openCgroupScope()))();
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let receipt: number | undefined;
    let setupError: string | undefined;
    let pdeathsig = false;
    let pdeathsigError: string | undefined;
    let started = false;

    const child = spawn(argv[0], argv.slice(1), {
      cwd: options.cwd,
      env: options.env,
      detached: true,
      shell: false,
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    if (scope && child.pid) { try { scope.add(child.pid); } catch { /* the scope is an extra kill, not a requirement */ } }

    const reap = () => {
      killGroup(child.pid);
      try { scope?.killAndRemove(); } catch { /* best effort */ }
    };
    const finish = (exitCode: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(readyTimer);
      reap();
      if (setupError) stderr = appendCapped(stderr, Buffer.from(`${setupError}\n`), options.maxOutputSize);
      resolve({ stdout, stderr, exitCode: timedOut ? -1 : exitCode, timedOut, pdeathsig, ...(pdeathsigError ? { pdeathsigError } : {}), cgroup: !!scope });
    };
    const timer = setTimeout(() => { timedOut = true; reap(); }, options.timeout);
    const readyTimer = setTimeout(() => {
      if (started) return;
      setupError = "Sandbox supervisor did not report ready (the containment wrapper could not pass the IPC channel).";
      reap();
    }, Math.min(options.timeout, deps.readyTimeoutMs ?? 10000));

    child.stdout?.on("data", (chunk: Buffer) => { stdout = appendCapped(stdout, chunk, options.maxOutputSize); });
    child.stderr?.on("data", (chunk: Buffer) => { stderr = appendCapped(stderr, chunk, options.maxOutputSize); });
    child.on("message", (message: unknown) => {
      const m = message as { type?: unknown; code?: unknown; pdeathsig?: unknown; pdeathsigError?: unknown } | null;
      if (m && m.type === "supervisor-ready") {
        if (started) return; // a duplicate receipt is ignored, never a second start
        started = true;
        pdeathsig = m.pdeathsig === true;
        if (typeof m.pdeathsigError === "string") pdeathsigError = m.pdeathsigError.slice(0, 300);
        clearTimeout(readyTimer);
        child.send({ type: "start", command, args }, (error) => {
          if (error) { setupError = `Sandbox supervisor start failed: ${error.message}`; reap(); }
        });
      } else if (m && m.type === "sandbox-exit" && Number.isInteger(m.code)) {
        if (receipt === undefined) receipt = m.code as number; // the first receipt wins; a duplicate exit is ignored
      } else {
        setupError = setupError || "Sandbox supervisor sent an invalid message";
      }
    });
    child.on("error", (err) => {
      setupError = err.message;
      finish(1);
    });
    // 'exit', not 'close': a background descendant can hold the stdio pipes. The group (and, in the
    // namespace tier, the namespace) is already gone by now; the short delay lets buffered output land.
    child.on("exit", (code) => {
      clearTimeout(timer);
      reap();
      setTimeout(() => {
        if (receipt === undefined && !timedOut && !setupError) setupError = "Sandbox supervisor exited without a payload receipt.";
        finish(receipt ?? (typeof code === "number" && code !== 0 ? code : 1));
      }, 30);
    });
  });
}
