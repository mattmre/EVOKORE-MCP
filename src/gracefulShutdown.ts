// One idempotent shutdown path for every long-lived entrypoint (stdio server, HTTP server, voice sidecar).
// Same design on both OSes; only the signal set differs (SIGBREAK is the Windows Ctrl+Break, SIGTERM does not
// exist there). A parent that cannot send a signal (Windows) sends {type:'evokore:shutdown'} over an IPC channel.

export type ShutdownMode = "stdio" | "http" | "sidecar";

export const SHUTDOWN_IPC_TYPE = "evokore:shutdown";

/** The signals that really reach a Node process: POSIX SIGTERM/SIGINT/SIGHUP, win32 SIGINT/SIGBREAK/SIGHUP. */
export function shutdownSignals(platform: NodeJS.Platform = process.platform): NodeJS.Signals[] {
  return platform === "win32" ? ["SIGINT", "SIGBREAK", "SIGHUP"] : ["SIGTERM", "SIGINT", "SIGHUP"];
}

type Listener = (...args: any[]) => void;

/** The slice of `process` the installer touches; tests pass an EventEmitter-backed fake. */
export interface ShutdownHost {
  on(event: string, listener: Listener): unknown;
  off(event: string, listener: Listener): unknown;
  listenerCount?(event: string): number;
  send?: unknown;
  channel?: { unref?: () => void } | null;
  stdin?: { on(event: string, listener: Listener): unknown; off(event: string, listener: Listener): unknown; resume?: () => unknown } | null;
}

export interface GracefulShutdownOptions {
  mode: ShutdownMode;
  /** Hard-exit watchdog: a hung teardown must not keep the process alive. Default 10 s. */
  hardExitMs?: number;
  /** Shut down when stdin closes. Always on in stdio mode; opt-in elsewhere (default: EVOKORE_SHUTDOWN_ON_STDIN_CLOSE=true). */
  stdinClose?: boolean;
  platform?: NodeJS.Platform;
  host?: ShutdownHost;
  exit?: (code: number) => void;
  /** Resolves once the line is flushed, so the sentinel is not lost to process.exit. */
  write?: (line: string) => Promise<void> | void;
}

export interface ShutdownHandle {
  /** Start (or join) the single shutdown. Resolves after exit() was called; the real exit never returns. */
  trigger(reason: string): Promise<void>;
  readonly stopping: boolean;
  /** Remove every listener this install added. */
  uninstall(): void;
}

const defaultWrite = (line: string): Promise<void> =>
  new Promise<void>((resolve) => {
    try { process.stderr.write(`${line}\n`, () => resolve()); } catch { resolve(); }
  });

/**
 * Install the triggers and return the handle. `run(reason)` is the teardown; it runs at most once. A second trigger
 * (any source) awaits the first. When it settles the sentinel `[EVOKORE] shutdown complete (reason=...)` is written
 * and the process exits 0 (1 if `run` threw or the watchdog fired).
 */
export function installGracefulShutdown(run: (reason: string) => Promise<void> | void, options: GracefulShutdownOptions): ShutdownHandle {
  const { mode, hardExitMs = 10000 } = options;
  const host: ShutdownHost = options.host ?? (process as unknown as ShutdownHost);
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const write = options.write ?? defaultWrite;
  const platform = options.platform ?? process.platform;
  const stdinClose = mode === "stdio" || (options.stdinClose ?? process.env.EVOKORE_SHUTDOWN_ON_STDIN_CLOSE === "true");
  let inFlight: Promise<void> | undefined;
  const added: Array<[string, Listener, { off(event: string, listener: Listener): unknown }]> = [];
  const listen = (target: { on(event: string, listener: Listener): unknown; off(event: string, listener: Listener): unknown }, event: string, listener: Listener) => {
    target.on(event, listener);
    added.push([event, listener, target]);
  };

  const trigger = (reason: string): Promise<void> => {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      const watchdog = setTimeout(() => {
        try { void write(`[EVOKORE] shutdown timed out after ${hardExitMs} ms (reason=${reason}); forcing exit`); } catch { /* exiting anyway */ }
        exit(1);
      }, hardExitMs);
      let failure: unknown;
      try { await run(reason); } catch (error) { failure = error; }
      await write(failure === undefined
        ? `[EVOKORE] shutdown complete (reason=${reason})`
        : `[EVOKORE] shutdown failed (reason=${reason}): ${(failure as Error)?.message ?? String(failure)}`);
      clearTimeout(watchdog);
      exit(failure === undefined ? 0 : 1);
    })();
    return inFlight;
  };

  for (const signal of shutdownSignals(platform)) listen(host, signal, () => { void trigger(signal); });

  // IPC: the only portable "please stop" a Windows parent can send. The channel only exists when the parent asked for it.
  if (typeof host.send === "function") {
    // Another consumer (a test runner's worker) already owns the channel: leave its ref state alone.
    const sole = (host.listenerCount?.("message") ?? 0) === 0;
    listen(host, "message", (message: unknown) => {
      if (message && typeof message === "object" && (message as { type?: unknown }).type === SHUTDOWN_IPC_TYPE) void trigger("ipc");
    });
    // A message listener refs the channel; IPC must not be what keeps the process alive.
    if (sole) host.channel?.unref?.();
    // Losing the parent ends an HTTP/sidecar server; a stdio server is governed by its own stdin instead.
    if (mode !== "stdio") listen(host, "disconnect", () => { void trigger("ipc-disconnect"); });
  }

  if (stdinClose && host.stdin) {
    listen(host.stdin, "end", () => { void trigger("stdin-closed"); });
    listen(host.stdin, "close", () => { void trigger("stdin-closed"); });
    // A stream nobody reads is paused and never reports EOF, so these listeners alone would never fire outside stdio mode
    // (stdio's own transport is the reader). Resuming discards any data: an http/sidecar parent has nothing to send here.
    if (mode !== "stdio") host.stdin.resume?.();
  }

  return {
    trigger,
    get stopping() { return inFlight !== undefined; },
    uninstall() { for (const [event, listener, target] of added.splice(0)) target.off(event, listener); },
  };
}
