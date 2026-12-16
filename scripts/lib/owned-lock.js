'use strict';
/**
 * Shared O_EXCL owner-record lockfile (WP-K, S6-5 / S9-07; owner decision X2). Used by the HITL state lock, the TillDone
 * task lock and (WP-J, S9-10) log-rotation's `<file>.rotate.lock`; the TS twin is the thin wrapper src/ownedLock.ts.
 *
 * POLICY (X2): a stale lock is NEVER taken over automatically. A busy lock is reported with its holder (pid, start time,
 * start token, nonce, liveness) and the operator breaks it by hand: `--break-lock <nonce>`. The nonce is the proof that
 * the operator looked at THIS lock; a different/replaced lock has a different nonce and is refused.
 *
 * Acquire: read our start token, then open(path,'wx') and write {pid,nonce,startedAt,operation,processStart}; the fd stays open until release().
 * Release: keep our fd pinned; EVERY unlink attempt verifies regular-file type, bigint dev/ino and our nonce via a
 *          nonblocking/no-follow descriptor and one bounded read. A foreign/replaced/unverifiable path is left.
 *          Node has no atomic conditional unlink: a swap AFTER the final lstat and BEFORE unlink is still possible.
 * Break:   take the `<lock>.break` sidecar (wx; two breakers cannot race), re-read the lock (id must equal the nonce, the
 *          holder must be dead / pid-reused unless --force), rename it to `<lock>.stale-<nonce>`, VERIFY the tombstone is
 *          the file just examined (dev/ino/id), then unlink it. A wrong tombstone is linked back, never discarded.
 * An unparsable owner record gets the id `corrupt-<sha256[:16]>` (so it too can be broken by hand) and is refused while
 * younger than graceMs (a holder between open() and its first write looks the same).
 * win32 differs only in: EPERM/EACCES/EBUSY on open/unlink/rename (delete-pending, AV/indexer handles) are retried with
 * bounded backoff; POSIX never retries. `platform`, `fs`, `sleep`, `now`, `identity` are injectable.
 */
const nodeFs = require('fs');
const path = require('path');
const crypto = require('crypto');
const processIdentity = require('./process-identity');
const { BIGINT, sameFileId } = require('./file-identity');

const RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RETRY_DELAYS_MS = [5, 10, 20, 40, 80, 160];
const DEFAULT_RETRY_MS = 20;
const DEFAULT_TIMEOUT_MS = 250;
const DEFAULT_GRACE_MS = 2000;
const MAX_OWNER_BYTES = 65536;

class OwnedLockError extends Error {
  constructor(code, message, details) { super(message); this.name = 'OwnedLockError'; this.code = code; if (details) this.details = details; }
}

const fsOf = o => (o && o.fs) || nodeFs;
const platformOf = o => (o && o.platform) || process.platform;
const nowOf = o => ((o && o.now) || Date.now)();
const sleepSync = ms => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const safeOperation = operation => String(operation || 'lock').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || 'lock';

/** win32 only: retry a transient EPERM/EACCES/EBUSY with bounded backoff (~315 ms); every other platform/code throws at once. */
function retry(op, o) {
  for (let i = 0; ; i++) {
    try { return op(); } catch (error) {
      if (platformOf(o) !== 'win32' || !RETRY_CODES.has(String((error && error.code) || '')) || i >= RETRY_DELAYS_MS.length) throw error;
      ((o && o.sleep) || sleepSync)(RETRY_DELAYS_MS[i]);
    }
  }
}

const sameSnapshot = (a, b) => b.isFile() && sameFileId(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;

/**
 * Best-effort cleanup in a trusted local directory, including manual-recovery/reacquisition races during backoff.
 * The acquired fd stays open through ALL retries, pinning its identity against inode reuse. A failed first write
 * has no reliable nonce, so only that pinned identity and regular-file type authorize its cleanup.
 * O_NONBLOCK prevents an open-time FIFO substitution from hanging on POSIX; O_NOFOLLOW rejects symlinks where
 * supported. Byte count/read calls are bounded, not arbitrary filesystem latency (e.g. a stalled remote mount).
 * Revalidate INSIDE retry, immediately before each unlink. This is not an atomic compare-and-unlink and cannot
 * defend against a writer replacing the entry in the final lstat/unlink gap or changing parent directories.
 */
function unlinkOwned(file, fd, nonce, o) {
  const f = fsOf(o);
  const expected = f.fstatSync(fd, BIGINT);
  if (!expected.isFile()) return false;
  return retry(() => {
    const before = f.lstatSync(file, BIGINT);
    if (!before.isFile() || !sameFileId(before, expected)) return false;
    let readFd;
    try {
      let verified = before;
      if (nonce !== undefined) {
        // Use host constants, not the injected retry platform; win32 may not expose the POSIX flags.
        const flags = nodeFs.constants.O_RDONLY | (nodeFs.constants.O_NONBLOCK || 0) | (nodeFs.constants.O_NOFOLLOW || 0);
        readFd = f.openSync(file, flags);
        const stat = f.fstatSync(readFd, BIGINT);
        if (!stat.isFile() || !sameFileId(stat, expected) || stat.size > BigInt(MAX_OWNER_BYTES)) return false;
        const raw = Buffer.alloc(MAX_OWNER_BYTES + 1);
        const bytes = f.readSync(readFd, raw, 0, raw.length, 0);
        // Refuse short reads, growth and truncation, even when a short prefix happens to be valid JSON.
        if (bytes !== Number(stat.size) || bytes > MAX_OWNER_BYTES) return false;
        const current = JSON.parse(raw.subarray(0, bytes).toString('utf8'));
        if (!current || current.nonce !== nonce) return false;
        verified = f.fstatSync(readFd, BIGINT);
        if (!sameSnapshot(stat, verified)) return false;
      }
      if (!sameSnapshot(verified, f.lstatSync(file, BIGINT))) return false;
      f.unlinkSync(file);
      return true;
    } finally {
      if (readFd !== undefined) { try { f.closeSync(readFd); } catch { /* acquired fd still pins identity */ } }
    }
  }, o);
}

const startOf = o => (o && o.identity && o.identity.getProcessStart) ? o.identity.getProcessStart : processIdentity.getProcessStart;
const holderOf = o => (o && o.identity && o.identity.holderStatus) ? o.identity.holderStatus : processIdentity.holderStatus;
const identityOpts = o => ({ platform: o && o.platform, kill: o && o.kill, env: o && o.env, probeTimeoutMs: o && o.probeTimeoutMs });

/** Non-blocking acquire. Returns { path, owner, release() } or null when the lock file already exists. */
function tryAcquire(lockFile, operation, o) {
  const f = fsOf(o);
  const file = path.resolve(lockFile);
  f.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  // A busy lock answers at once: the (possibly seconds-long) start-token probe below is skipped. 'wx' stays the only arbiter.
  if (f.existsSync(file)) return null;
  const pid = (o && o.pid) || process.pid;
  // Probe BEFORE creating the file: on win32 without koffi this is a PowerShell spawn, and the lock file must not sit empty
  // (an unreadable owner record) for that long. Pure reordering: nothing here takes a lock over.
  const processStart = startOf(o)(pid, identityOpts(o));
  let fd;
  try { fd = retry(() => f.openSync(file, 'wx', 0o600), o); } catch (error) {
    if (error && error.code === 'EEXIST') return null;
    throw error;
  }
  const owner = {
    pid,
    nonce: crypto.randomBytes(16).toString('hex'),
    startedAt: nowOf(o),
    operation: safeOperation(operation),
    processStart,
  };
  try {
    f.writeFileSync(fd, JSON.stringify(owner), 'utf8');
    f.fsyncSync(fd);
  } catch (error) {
    try { unlinkOwned(file, fd, undefined, o); } catch { /* leave it: --inspect / --break-lock report it */ }
    try { f.closeSync(fd); } catch { /* preserve the original write/fsync error */ }
    throw error;
  }
  let released = false;
  return {
    path: file,
    owner,
    release() {
      if (released) return false;
      released = true;
      let removed = false;
      try { removed = unlinkOwned(file, fd, owner.nonce, o); } catch { /* ownership/read/unlink failure: leave the path */ }
      try { f.closeSync(fd); } catch { return false; }
      return removed;
    },
  };
}

async function acquireAsync(lockFile, operation, options) {
  const c = options || {};
  const timeoutMs = Number.isFinite(c.timeoutMs) ? Math.max(0, c.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const retryMs = Number.isFinite(c.retryMs) ? Math.max(1, c.retryMs) : DEFAULT_RETRY_MS;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const lock = tryAcquire(lockFile, operation, c);
      if (lock) return lock;
    } catch { return null; }
    const remaining = deadline - Date.now();
    if (remaining <= 0) return null;
    await delay(Math.min(retryMs, remaining));
  }
}

function runSyncCallback(lock, callback, label) {
  let callbackError, didThrow = false, value;
  try {
    if (callback && callback.constructor && callback.constructor.name === 'AsyncFunction') throw new TypeError(label + ' callback must be synchronous');
    value = callback();
    if (value && typeof value.then === 'function') { Promise.resolve(value).catch(() => {}); throw new TypeError(label + ' callback must be synchronous'); }
  } catch (error) { callbackError = error; didThrow = true; }
  const released = lock.release();
  if (didThrow) throw callbackError;
  if (!released) throw new Error(label + ' ownership could not be verified during release');
  return { acquired: true, value };
}

function withLockSync(lockFile, operation, callback, options) {
  const lock = tryAcquire(lockFile, operation, options);
  return lock ? runSyncCallback(lock, callback, (options && options.label) || 'Lock') : { acquired: false };
}

async function withLockAsync(lockFile, operation, callback, options) {
  const lock = await acquireAsync(lockFile, operation, options);
  return lock ? runSyncCallback(lock, callback, (options && options.label) || 'Lock') : { acquired: false };
}

/** Read the owner record at `file` (no side effects). */
function readOwner(file, o) {
  const f = fsOf(o);
  let stat;
  try { stat = f.lstatSync(file, BIGINT); } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      let parentExists = false;
      try { parentExists = f.statSync(path.dirname(file)).isDirectory(); } catch { /* parent missing or unreadable */ }
      return { exists: false, parentMissing: !parentExists };
    }
    throw error;
  }
  let raw = Buffer.alloc(0), owner = null;
  if (stat.isFile() && stat.size <= MAX_OWNER_BYTES) {
    raw = f.readFileSync(file);
    try {
      const parsed = JSON.parse(raw.toString('utf8'));
      if (parsed && typeof parsed === 'object' && Number.isSafeInteger(parsed.pid) && typeof parsed.nonce === 'string' && /^[0-9a-f]{32}$/.test(parsed.nonce)) owner = parsed;
    } catch { owner = null; }
  } else raw = Buffer.from(stat.isFile() ? 'oversized' : 'not-a-regular-file');
  const id = owner ? owner.nonce : 'corrupt-' + crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);
  // `stat` is a bigint stat (identity only); mtimeMs is converted once here for the age arithmetic and the JSON report.
  return { exists: true, stat, mtimeMs: Number(stat.mtimeMs), owner, id, raw };
}

/** Everything an operator needs to decide about a lock. Never throws for an absent lock. */
function describe(lockFile, o) {
  const file = path.resolve(lockFile);
  const read = readOwner(file, o);
  if (!read.exists) return { path: file, exists: false, parentMissing: read.parentMissing };
  const owner = read.owner;
  return {
    path: file, exists: true, parentMissing: false,
    id: read.id, corrupt: !owner, owner,
    pid: owner ? owner.pid : null,
    processStart: owner ? (owner.processStart || null) : null,
    startedAt: owner && Number.isFinite(owner.startedAt) ? owner.startedAt : null,
    operation: owner && typeof owner.operation === 'string' ? owner.operation : null,
    mtimeMs: read.mtimeMs,
    ageMs: Math.max(0, nowOf(o) - (owner && Number.isFinite(owner.startedAt) ? owner.startedAt : read.mtimeMs)),
    holder: owner ? holderOf(o)(owner.pid, owner.processStart || null, identityOpts(o)) : null,
  };
}

const HOLDER_TEXT = {
  dead: 'holder process is gone',
  'pid-reused': 'holder process is gone (its pid now belongs to a different process)',
  'same-process': 'holder process is RUNNING',
  'no-start-recorded': 'holder pid is running, start time was not recorded (cannot rule out the holder)',
  'start-unknown': 'holder pid is running, its start time cannot be read (cannot rule out the holder)',
};

/** Human text for a busy lock: holder facts, then the exact manual break command. `breakCommand` may contain `<nonce>`. */
function formatBusy(info, config) {
  const c = config || {};
  const label = c.label || 'Lock';
  if (!info.exists) return label + ' is not present at ' + info.path + (info.parentMissing ? ' (its directory does not exist)' : '') + '; it was released or never taken.';
  const lines = [label + ' is held: ' + info.path];
  if (info.corrupt) lines.push('  owner record unreadable or malformed (holder unknown); lock age ' + Math.round(info.ageMs / 1000) + 's');
  else lines.push('  holder pid ' + info.pid + ', started ' + (info.startedAt ? new Date(info.startedAt).toISOString() : 'unknown') + ', operation ' + (info.operation || 'unknown')
    + ', process start ' + (info.processStart || 'not recorded') + ', ' + (HOLDER_TEXT[info.holder.reason] || info.holder.reason));
  lines.push('  nonce ' + info.id);
  lines.push('  No automatic takeover. Wait for the holder to finish.');
  if (info.exists && (info.corrupt || !info.holder.alive)) {
    lines.push('  If you have confirmed the holder is gone, break it by hand: ' + (c.breakCommand || '--break-lock <nonce>').replace(/<nonce>/g, info.id));
  } else if (c.breakCommand) {
    lines.push('  Only if you are certain the running holder is hung: ' + c.breakCommand.replace(/<nonce>/g, info.id) + ' --force');
  }
  return lines.join('\n');
}

/** describe() + formatBusy() that cannot itself throw (diagnostics must never mask the busy error). */
function describeBusy(lockFile, config, o) {
  try { return formatBusy(describe(lockFile, o), config); } catch (error) {
    return ((config && config.label) || 'Lock') + ' is busy: ' + path.resolve(lockFile) + ' (holder unreadable: ' + (error && error.message) + ')';
  }
}

/** Manual break. Throws OwnedLockError {ENOLOCK|ENONCE|EHOLDER_ALIVE|ETOO_YOUNG|EBREAK_BUSY|ECHANGED|ETOMBSTONE|ERESTORE_FAILED|EUSAGE}. */
function breakLock(lockFile, nonce, o) {
  const f = fsOf(o);
  const c = o || {};
  const file = path.resolve(lockFile);
  if (typeof nonce !== 'string' || !/^[0-9a-zA-Z-]{8,80}$/.test(nonce)) throw new OwnedLockError('EUSAGE', '--break-lock needs the nonce printed by --inspect');
  const sidecar = file + '.break';
  let sfd;
  try { sfd = retry(() => f.openSync(sidecar, 'wx', 0o600), o); } catch (error) {
    if (error && error.code === 'EEXIST') throw new OwnedLockError('EBREAK_BUSY', 'Another --break-lock is in progress or died mid-break. If none is running, remove ' + sidecar + ' by hand and retry.');
    throw error;
  }
  try {
    try { f.writeFileSync(sfd, JSON.stringify({ pid: process.pid, startedAt: nowOf(o) })); } catch { /* sidecar content is diagnostic only */ }
    const before = readOwner(file, o);
    if (!before.exists) throw new OwnedLockError('ENOLOCK', 'No lock at ' + file + ' (already released).');
    if (before.id !== nonce) throw new OwnedLockError('ENONCE', 'Nonce does not match the lock now present at ' + file + ' (it is ' + before.id + '). It was replaced; run --inspect again.', { id: before.id });
    let holder = null;
    if (before.owner) {
      holder = holderOf(o)(before.owner.pid, before.owner.processStart || null, identityOpts(o));
      if (holder.alive && !c.force) throw new OwnedLockError('EHOLDER_ALIVE', 'Holder pid ' + before.owner.pid + ' is still running (' + holder.reason + '); refusing. Use --force only if you are certain it is hung.', { holder });
    } else {
      const age = nowOf(o) - before.mtimeMs;
      const grace = Number.isFinite(c.graceMs) ? c.graceMs : DEFAULT_GRACE_MS;
      if (age < grace && !c.force) throw new OwnedLockError('ETOO_YOUNG', 'The lock has no readable owner record and is only ' + Math.round(age) + ' ms old (a holder may be mid-write); retry shortly or use --force.');
    }
    const tombstone = file + '.stale-' + before.id;
    if (f.existsSync(tombstone)) throw new OwnedLockError('ETOMBSTONE', 'A tombstone from an earlier break already exists: ' + tombstone + '. Inspect it and remove it by hand.');
    retry(() => f.renameSync(file, tombstone), o);
    const after = readOwner(tombstone, o);
    if (!after.exists || after.id !== before.id || !sameFileId(after.stat, before.stat)) {
      try { f.linkSync(tombstone, file); f.unlinkSync(tombstone); } catch (error) {
        throw new OwnedLockError('ERESTORE_FAILED', 'The lock changed while it was being broken and could not be put back; the file taken is kept at ' + tombstone + ' (' + (error && error.message) + ').');
      }
      throw new OwnedLockError('ECHANGED', 'The lock changed while it was being broken; it was restored untouched. Run --inspect again.');
    }
    retry(() => f.unlinkSync(tombstone), o);
    return { broken: true, path: file, id: before.id, owner: before.owner, holder, forced: !!c.force && !!(holder && holder.alive) };
  } finally {
    try { f.closeSync(sfd); } catch { /* ignore */ }
    try { retry(() => f.unlinkSync(sidecar), o); } catch { /* the operator is told about a leftover sidecar by EBREAK_BUSY */ }
  }
}

/** Shared CLI flag parser: --inspect, --break-lock <nonce>, --force, --json. Everything else lands in `rest`. */
function parseLockFlags(argv) {
  const out = { inspect: false, breakNonce: null, force: false, json: false, rest: [], errors: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--inspect') out.inspect = true;
    else if (arg === '--force') out.force = true;
    else if (arg === '--json') out.json = true;
    else if (arg === '--break-lock') {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) out.errors.push('--break-lock requires a nonce'); else out.breakNonce = argv[++i];
    } else out.rest.push(arg);
  }
  if (out.inspect && out.breakNonce !== null) out.errors.push('Choose --inspect or --break-lock, not both');
  return out;
}

/** Runs --inspect / --break-lock for one lock file. Returns the exit code (0 ok, 1 refused/failed, 2 usage). */
function runLockCommand(flags, config) {
  const c = config || {};
  const out = c.stdout || (text => process.stdout.write(text + '\n'));
  const err = c.stderr || (text => process.stderr.write(text + '\n'));
  const o = c.options || {};
  if (flags.errors.length) { err(flags.errors.join('\n')); return 2; }
  if (flags.breakNonce !== null) {
    try {
      const r = breakLock(c.lockFile, flags.breakNonce, { ...o, force: flags.force });
      if (flags.json) out(JSON.stringify({ broken: true, path: r.path, id: r.id, pid: r.owner ? r.owner.pid : null, forced: r.forced }));
      else out('Broke ' + (c.label || 'lock') + ' ' + r.path + ' (nonce ' + r.id + (r.owner ? ', holder pid ' + r.owner.pid : ', unreadable owner') + (r.forced ? ', FORCED over a running holder' : '') + ').');
      return 0;
    } catch (error) {
      if (!(error instanceof OwnedLockError)) throw error;
      if (flags.json) out(JSON.stringify({ broken: false, code: error.code, message: error.message }));
      else err(error.message);
      return error.code === 'EUSAGE' ? 2 : 1;
    }
  }
  const info = describe(c.lockFile, o);
  if (flags.json) out(JSON.stringify(info));
  else out(formatBusy(info, { label: c.label, breakCommand: c.breakCommand }));
  return 0;
}

/** The exact manual-recovery command for an arbitrary lock file (this module doubles as the generic CLI). `<nonce>` is filled in by formatBusy. */
const breakCommandFor = lockFile => 'node "' + __filename + '" --lock-file "' + path.resolve(lockFile) + '" --break-lock <nonce>';

function cliMain(argv, io) {
  const flags = parseLockFlags(argv);
  let lockFile = null;
  for (let i = 0; i < flags.rest.length; i++) {
    if (flags.rest[i] === '--lock-file' && i + 1 < flags.rest.length) lockFile = flags.rest[++i];
    else flags.errors.push('Unknown or incomplete argument: ' + flags.rest[i]);
  }
  if (!lockFile && !flags.errors.length) flags.errors.push('Usage: owned-lock.js --lock-file <path> (--inspect | --break-lock <nonce> [--force]) [--json]');
  return runLockCommand(flags, { lockFile, label: 'Lock', breakCommand: lockFile ? breakCommandFor(lockFile) : undefined, ...(io || {}) });
}

module.exports = {
  OwnedLockError, tryAcquire, acquireAsync, withLockSync, withLockAsync,
  readOwner, describe, formatBusy, describeBusy, breakLock, breakCommandFor, parseLockFlags, runLockCommand, cliMain, retry,
  DEFAULT_RETRY_MS, DEFAULT_TIMEOUT_MS, DEFAULT_GRACE_MS,
  HOOK_PROBE_TIMEOUT_MS: processIdentity.HOOK_PROBE_TIMEOUT_MS,
};

if (require.main === module) {
  try { process.exitCode = cliMain(process.argv.slice(2)); } catch (error) {
    process.stderr.write('owned-lock: ' + (error && error.message) + '\n');
    process.exitCode = 1;
  }
}
