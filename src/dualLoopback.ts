import net from "net";

/**
 * Two loopback listeners, one per address family (S9-11). Twin of scripts/lib/dual-loopback.js (parity test:
 * tests/integration/dual-loopback.test.ts runs one table against both).
 *
 * A loopback bind (127.0.0.1 / localhost / ::1) opens `primary` on 127.0.0.1 and a plain net.Server on ::1 with
 * ipv6Only, so "localhost" never depends on which family the resolver or the client tries first. Sockets accepted on
 * ::1 are handed to `primary` ('connection'), so every request/upgrade/clientError listener and the keep-alive
 * bookkeeping stay on ONE http.Server. A host with no IPv6 loopback (EAFNOSUPPORT / EADDRNOTAVAIL /
 * EPROTONOSUPPORT: IPv6 disabled, Docker without ::1, some WSL setups) logs once and carries on IPv4-only. A ::1
 * EADDRINUSE on a fixed port is NOT tolerated: another process owning ::1:port would answer "localhost" clients that
 * resolve to IPv6, so it fails the start. With port 0 the pair is retried on a fresh ephemeral port. A
 * non-loopback bind stays a single plain listener. `createServer` and `log` are injectable so every branch runs on
 * every host.
 *
 * Literal host semantics: "127.0.0.1" and "localhost" mean the dual pair above (127.0.0.1 is the default, so it cannot
 * mean "IPv4 only"). A literal "::1" is an explicit IPv6 request: ONE listener on ::1 (ipv6Only), no 127.0.0.1 bind, and
 * an absent IPv6 loopback is fatal (the operator asked for ::1; silently serving IPv4 would be a different bind).
 * isLoopbackHost is THE loopback classifier: src/HttpServer.ts imports it for its security checks.
 */
export const LOOPBACK_V4 = "127.0.0.1";
export const LOOPBACK_V6 = "::1";
export const V6_ABSENT_CODES: ReadonlySet<string> = new Set(["EAFNOSUPPORT", "EADDRNOTAVAIL", "EPROTONOSUPPORT"]);
export const EPHEMERAL_ATTEMPTS = 8;

const normalizeHost = (host: string): string => String(host || "").trim().replace(/^\[|\]$/g, "").toLowerCase();
export function isLoopbackHost(host: string): boolean {
  const h = normalizeHost(host);
  return h === LOOPBACK_V4 || h === "localhost" || h === LOOPBACK_V6;
}
/** True for an explicit "::1" / "[::1]" request (IPv6-only single listener, fatal when absent). */
export const isExplicitV6Host = (host: string): boolean => normalizeHost(host) === LOOPBACK_V6;

/** Resolves once `server` is listening; rejects with the listen error and leaves no stray listener behind. */
export function listenOn(server: net.Server, options: net.ListenOptions): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onError = (err: Error): void => { server.removeListener("listening", onListening); reject(err); };
    const onListening = (): void => { server.removeListener("error", onError); resolve(); };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(options);
  });
}

/** Closes a server that may never have listened; never rejects. */
export function closeServer(server: net.Server): Promise<void> {
  return new Promise<void>((resolve) => { try { server.close(() => resolve()); } catch { resolve(); } });
}

export interface LoopbackListenOptions {
  port: number;
  host: string;
  /** Log prefix (default "[EVOKORE-HTTP]"). */
  tag?: string;
  log?: (message: string) => void;
  /** Factory for the ::1 listener (tests inject a server whose listen fails with EAFNOSUPPORT etc). */
  createServer?: () => net.Server;
}
export interface LoopbackHandle {
  port: number;
  /** The ::1 listener, or null when IPv6 loopback is absent or the bind was not loopback. */
  secondary: net.Server | null;
  /** "v6-only": an explicit ::1 request, served by the primary alone. */
  ipv6: "bound" | "absent" | "not-loopback" | "v6-only";
  /** Closes the primary and the secondary; never rejects. */
  close(): Promise<void>;
}

export async function listenLoopback(primary: net.Server, o: LoopbackListenOptions): Promise<LoopbackHandle> {
  // noDelay: http.Server defaults it on, a plain net.Server does not, and ::1 sockets would otherwise run Nagle.
  const log = o.log ?? ((m: string) => console.error(m)), make = o.createServer ?? (() => net.createServer({ noDelay: true })), tag = o.tag ?? "[EVOKORE-HTTP]";
  const portOf = (): number => (primary.address() as net.AddressInfo).port;
  const handle = (port: number, secondary: net.Server | null, ipv6: LoopbackHandle["ipv6"]): LoopbackHandle => ({
    port, secondary, ipv6,
    close: () => Promise.all([closeServer(primary), secondary ? closeServer(secondary) : Promise.resolve()]).then(() => undefined),
  });
  if (!isLoopbackHost(o.host)) {
    await listenOn(primary, { port: o.port, host: o.host });
    return handle(portOf(), null, "not-loopback");
  }
  if (isExplicitV6Host(o.host)) {
    try { await listenOn(primary, { port: o.port, host: LOOPBACK_V6, ipv6Only: true }); }
    catch (err) {
      const code = String((err as NodeJS.ErrnoException | undefined)?.code ?? "");
      if (V6_ABSENT_CODES.has(code)) log(`${tag} host ${LOOPBACK_V6} requested but IPv6 loopback is unavailable (${code}); not falling back to IPv4`);
      throw err;
    }
    return handle(portOf(), null, "v6-only");
  }
  for (let attempt = 1; ; attempt++) {
    await listenOn(primary, { port: o.port, host: LOOPBACK_V4 });
    const port = portOf(), secondary = make();
    secondary.on("connection", (socket) => { primary.emit("connection", socket); });
    try {
      await listenOn(secondary, { port, host: LOOPBACK_V6, ipv6Only: true });
    } catch (err) {
      const code = String((err as NodeJS.ErrnoException | undefined)?.code ?? "");
      if (V6_ABSENT_CODES.has(code)) {
        log(`${tag} IPv6 loopback unavailable (${code}); continuing IPv4-only on ${LOOPBACK_V4}:${port}`);
        return handle(port, null, "absent");
      }
      await closeServer(primary);
      if (code === "EADDRINUSE" && o.port === 0 && attempt < EPHEMERAL_ATTEMPTS) continue;
      throw err;
    }
    // A late socket error must never take the process down; it is logged and the listener keeps running.
    secondary.on("error", (err) => { log(`${tag} IPv6 loopback listener error: ${err?.message ?? err}`); });
    return handle(port, secondary, "bound");
  }
}
