import { spawn, type ChildProcess } from "node:child_process";

/**
 * libc names to try for prctl, in order. glibc ships "libc.so.6"; musl (Alpine) has no such file and names its
 * libc "libc.musl-<arch>.so.1" (the dynamic loader is also "ld-musl-<arch>.so.1"). Pure so it unit-tests on any OS.
 */
export function libcCandidates(arch: string = process.arch): string[] {
  const musl: Record<string, string> = { x64: "x86_64", arm64: "aarch64", arm: "armhf", ia32: "i386", ppc64: "ppc64le", s390x: "s390x", riscv64: "riscv64" };
  const names = ["libc.so.6", "libc.so"];
  if (musl[arch]) names.push(`libc.musl-${musl[arch]}.so.1`, `ld-musl-${musl[arch]}.so.1`);
  return names;
}

/**
 * Grace a payload gets after a SIGTERM that reaches the supervisor while its owner is still connected, before the
 * supervisor takes the group down itself. Must exceed ContainedStdioTransport's default graceMs (1500): the transport
 * sends the group SIGTERM, waits graceMs, then SIGKILLs the group, so its own escalation normally wins and this is only
 * the backstop for a SIGTERM sender that never escalates.
 */
export const SIGTERM_FALLBACK_MS = 4000;

// This trusted supervisor cannot start a payload until its parent has assigned
// it to an owned Windows Job Object and sent the start message over private IPC.
if (require.main === module) {
  let started = false;
  let reported = false;
  // POSIX: a supervisor spawned detached leads its own group, so when the payload is gone one group SIGKILL also takes
  // whatever it left behind (this process included, hence the exit code is reported over IPC first). Not a group
  // leader (ESRCH): nothing to kill. win32: the parent owns the Job and closes it when the supervisor exits.
  const endGroup = (code: number): never => {
    if (process.platform !== "win32") {
      try { process.kill(-process.pid, "SIGKILL"); } catch { /* not a group leader */ }
    }
    return process.exit(code);
  };
  const report = (code: number, signal: NodeJS.Signals | null) => {
    if (reported) return;
    reported = true;
    if (!process.send || !process.connected) endGroup(1);
    process.send!({ type: "sandbox-exit", code, signal }, (error) => {
      endGroup(error ? 1 : code);
    });
  };
  let running: ChildProcess | undefined;
  const ownerGone = () => {
    // The owner is gone (or the SIGTERM grace below ran out). On POSIX take the payload down with us, explicitly per wrapper:
    //  - PID 1 (`unshare --fork --pid`: this supervisor is the namespace init): kill(-1) signals every other
    //    process in the namespace, setsid'd descendants included; the exit below then collapses the namespace.
    //  - otherwise (pgroup tier, bwrap child): kill(0) signals this process's own group. The payload is spawned
    //    without `detached`, so it is in that group, and so is any wrapper; this works whether or not this process
    //    leads the group (a -pid kill would be a no-op under bwrap, where it does not). bwrap's --die-with-parent
    //    covers a setsid'd descendant there. Three POSIX callers start this file (runPosixSandboxProcess, FleetManager
    //    and ContainedStdioTransport) and each spawns it with `detached: true`, so kill(0) can never reach the owner's
    //    group. That is a convention of those callers, not something this file enforces: a caller that spawned it
    //    without `detached` would have kill(0) signal the owner's own group.
    if (process.platform !== "win32") {
      try { process.kill(process.pid === 1 ? -1 : 0, "SIGKILL"); } catch { /* nothing left to signal */ }
    }
    // win32 is covered by the parent's Job (KILL_ON_JOB_CLOSE); on POSIX the group kill above normally takes this
    // process too. Reached when it did not: kill the payload directly.
    try { running?.kill("SIGKILL"); } catch { /* already exited */ }
    process.exit(1);
  };
  process.on("disconnect", ownerGone);
  // SIGTERM has two senders. (1) The kernel, as PR_SET_PDEATHSIG, when the owner died: ownerGone at once. (2) The owner's
  // ContainedStdioTransport.close() (a group SIGTERM, which reaches this process and the payload together) or an
  // operator's kill: the owner is alive, so the payload keeps a real grace window instead of being SIGKILLed with us.
  // The IPC channel tells them apart: !process.connected means the owner is gone. If the signal outruns the channel
  // teardown (the kernel signals this process before it has read the pipe EOF) the owner still looks connected, the
  // grace path runs, and the 'disconnect' event that follows within milliseconds reaches ownerGone anyway; the fallback
  // timer is a further bound should that event never come.
  let sigtermTimer: NodeJS.Timeout | undefined;
  process.on("SIGTERM", () => {
    if (!process.connected) { ownerGone(); return; }
    if (sigtermTimer) return; // the first SIGTERM already armed the fallback
    const payload = running;
    const live = !!payload && payload.exitCode === null && payload.signalCode === null;
    // No payload to give a grace window to. (A payload that already exited has reported, and its receipt callback ends
    // the group; the timer below backs that up.)
    if (!live && !reported) { ownerGone(); return; }
    // Forward in case only this process was signalled. After a group SIGTERM the payload already has one; a second is
    // harmless to a handler that is idempotent, which any payload relying on the grace window must be.
    if (live) { try { payload!.kill("SIGTERM"); } catch { /* exited between the check and the kill */ } }
    // Not unref'd: nothing else may outlast the grace and keep the group alive.
    sigtermTimer = setTimeout(ownerGone, SIGTERM_FALLBACK_MS);
  });
  if (process.platform !== "win32") {
    // The POSIX runner (runPosixSandboxProcess) sends "start" only after this receipt, on EVERY non-win32
    // platform (macOS and BSD included); only the prctl call below is Linux-specific.
    let pdeathsig = false;
    let pdeathsigError: string | undefined;
    if (process.platform === "linux") {
      // PR_SET_PDEATHSIG: the kernel signals this supervisor when its parent dies. As PID 1 of a PID
      // namespace SIGKILL is right (the namespace collapses). Anywhere else SIGKILL would pre-empt the
      // group kill above and orphan the payload's group, so it is SIGTERM: the handler above sees the owner is gone
      // (!process.connected) and runs ownerGone, and the IPC 'disconnect' covers a signal that beats the channel teardown.
      // Under bwrap the supervisor is not PID 1 (bwrap's init is), and under `unshare --kill-child`
      // nothing signals this process when the owner dies: the IPC disconnect (ownerGone) is the path there.
      // Best effort: koffi is optional, and the receipt below reports the result.
      try {
        const koffi = require("koffi") as typeof import("koffi");
        const failures: string[] = [];
        for (const lib of libcCandidates()) {
          try {
            const prctl = koffi.load(lib).func("int prctl(int option, uint64_t arg2, uint64_t arg3, uint64_t arg4, uint64_t arg5)");
            pdeathsig = prctl(1, process.pid === 1 ? 9 : 15, 0, 0, 0) === 0;
            if (!pdeathsig) failures.push(`${lib}: prctl failed`);
            break;
          } catch (error) { failures.push(`${lib}: ${(error as Error).message.split("\n")[0]}`); }
        }
        if (!pdeathsig) pdeathsigError = `no libc exposed prctl (${failures.join("; ")})`;
      } catch (error) { pdeathsigError = `koffi unavailable (${(error as Error).message.split("\n")[0]})`; }
    }
    if (process.send) process.send({ type: "supervisor-ready", pdeathsig, ...(pdeathsigError ? { pdeathsigError } : {}) });
  }
  process.on("message", (message: unknown) => {
    const request = message as { type?: unknown; command?: unknown; args?: unknown; mode?: unknown; env?: unknown } | null;
    // mode "stdio-proxy" (ProxyManager): the payload inherits this process's stdin/stdout/stderr, so the parent's pipes
    // reach the child server directly; the payload pid is announced once it exists; env is the payload's own; and a
    // Windows .cmd/.bat shim (npx) is launched through cross-spawn, as the MCP SDK's own stdio transport does.
    const proxy = request?.mode === "stdio-proxy";
    const env = request?.env;
    if (started || !request || request.type !== "start" || typeof request.command !== "string"
        || !request.command || !Array.isArray(request.args) || !request.args.every(arg => typeof arg === "string")
        || (request.mode !== undefined && !proxy)
        || (env !== undefined && (!proxy || !env || typeof env !== "object" || Array.isArray(env)
            || !Object.values(env).every(value => typeof value === "string")))) {
      report(1, null);
      return;
    }
    started = true;
    try {
      const launch = proxy ? (require("cross-spawn") as typeof spawn) : spawn;
      const payload = launch(request.command, request.args, {
        cwd: process.cwd(), env: (env as NodeJS.ProcessEnv | undefined) ?? process.env, shell: false, windowsHide: true,
        stdio: proxy ? "inherit" : ["ignore", "inherit", "inherit"],
      });
      running = payload;
      payload.once("error", (error) => {
        process.stderr.write(`Sandbox payload failed to start: ${error.message}\n`);
        report(1, null);
      });
      if (proxy) payload.once("spawn", () => { try { process.send?.({ type: "sandbox-started", pid: payload.pid }); } catch { /* parent gone: disconnect handles it */ } });
      // A background descendant may retain stdout/stderr after payload exit.
      // Report exit now so the parent can terminate the job and drain its pipes.
      payload.once("exit", (code, signal) => report(typeof code === "number" ? code : 1, signal));
    } catch (error) {
      process.stderr.write(`Sandbox payload failed to start: ${String(error)}\n`);
      report(1, null);
    }
  });
}
