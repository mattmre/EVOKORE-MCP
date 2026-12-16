'use strict';
/**
 * Two loopback listeners, one per address family (S9-11). Twin of src/dualLoopback.ts (kept in step by
 * tests/integration/dual-loopback.test.ts, which runs one table against both).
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
 */
const net = require('net');

const LOOPBACK_V4 = '127.0.0.1';
const LOOPBACK_V6 = '::1';
const V6_ABSENT_CODES = new Set(['EAFNOSUPPORT', 'EADDRNOTAVAIL', 'EPROTONOSUPPORT']);
const EPHEMERAL_ATTEMPTS = 8;

const normalizeHost = host => String(host || '').trim().replace(/^\[|\]$/g, '').toLowerCase();
const isLoopbackHost = host => { const h = normalizeHost(host); return h === LOOPBACK_V4 || h === 'localhost' || h === LOOPBACK_V6; };
const isExplicitV6Host = host => normalizeHost(host) === LOOPBACK_V6;

/** Resolves once `server` is listening; rejects with the listen error and leaves no stray listener behind. */
function listenOn(server, options) {
  return new Promise((resolve, reject) => {
    const onError = err => { server.removeListener('listening', onListening); reject(err); };
    const onListening = () => { server.removeListener('error', onError); resolve(); };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(options);
  });
}

/** Closes a server that may never have listened; never rejects. */
function closeServer(server) {
  return new Promise(resolve => { try { server.close(() => resolve()); } catch { resolve(); } });
}

/**
 * @param {import('net').Server} primary  the http.Server that owns every connection
 * @param {{ port: number, host: string, tag?: string, log?: (m: string) => void, createServer?: () => import('net').Server }} o
 * @returns {Promise<{ port: number, secondary: import('net').Server | null, ipv6: 'bound' | 'absent' | 'not-loopback' | 'v6-only', close: () => Promise<void> }>}
 */
async function listenLoopback(primary, o) {
  // noDelay: http.Server defaults it on, a plain net.Server does not, and ::1 sockets would otherwise run Nagle.
  const log = o.log || (m => console.error(m)), make = o.createServer || (() => net.createServer({ noDelay: true })), tag = o.tag || '[EVOKORE-HTTP]';
  const handle = (port, secondary, ipv6) => ({
    port, secondary, ipv6,
    close: () => Promise.all([closeServer(primary), secondary ? closeServer(secondary) : Promise.resolve()]).then(() => undefined),
  });
  if (!isLoopbackHost(o.host)) {
    await listenOn(primary, { port: o.port, host: o.host });
    return handle(primary.address().port, null, 'not-loopback');
  }
  if (isExplicitV6Host(o.host)) {
    try { await listenOn(primary, { port: o.port, host: LOOPBACK_V6, ipv6Only: true }); }
    catch (err) {
      const code = String((err && err.code) || '');
      if (V6_ABSENT_CODES.has(code)) log(`${tag} host ${LOOPBACK_V6} requested but IPv6 loopback is unavailable (${code}); not falling back to IPv4`);
      throw err;
    }
    return handle(primary.address().port, null, 'v6-only');
  }
  for (let attempt = 1; ; attempt++) {
    await listenOn(primary, { port: o.port, host: LOOPBACK_V4 });
    const port = primary.address().port, secondary = make();
    secondary.on('connection', socket => { primary.emit('connection', socket); });
    try {
      await listenOn(secondary, { port, host: LOOPBACK_V6, ipv6Only: true });
    } catch (err) {
      const code = String((err && err.code) || '');
      if (V6_ABSENT_CODES.has(code)) {
        log(`${tag} IPv6 loopback unavailable (${code}); continuing IPv4-only on ${LOOPBACK_V4}:${port}`);
        return handle(port, null, 'absent');
      }
      await closeServer(primary);
      if (code === 'EADDRINUSE' && o.port === 0 && attempt < EPHEMERAL_ATTEMPTS) continue;
      throw err;
    }
    // A late socket error must never take the process down; it is logged and the listener keeps running.
    secondary.on('error', err => { log(`${tag} IPv6 loopback listener error: ${(err && err.message) || err}`); });
    return handle(port, secondary, 'bound');
  }
}

module.exports = { listenLoopback, listenOn, closeServer, isLoopbackHost, isExplicitV6Host, LOOPBACK_V4, LOOPBACK_V6, V6_ABSENT_CODES, EPHEMERAL_ATTEMPTS };
