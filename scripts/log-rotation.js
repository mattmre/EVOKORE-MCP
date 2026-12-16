#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Shared log rotation utilities for EVOKORE hook scripts.
 *
 * Two functions:
 *   rotateIfNeeded(filePath, opts) - rotate a single file when it exceeds maxBytes
 *   pruneOldSessions(sessionsDir, opts) - delete stale per-session JSONL files
 *
 * All operations are synchronous and wrapped in try/catch to guarantee
 * fail-safe behaviour (hooks MUST exit 0 on unexpected errors).
 */

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024; // 5 MB
const DEFAULT_MAX_ROTATIONS = 3;
const DEFAULT_MAX_AGE_DAYS = 30;
const DEFAULT_MAX_FILES = 100;

// S9-10. Rotation is a multi-step rename sequence, so two hooks rotating the same log at once would shift each other's
// files. A short O_EXCL `<file>.rotate.lock` (the shared owned-lock helper) serialises it. Policy (owner decision X2): a
// held lock is NEVER taken over - this attempt is skipped (the next append retries) and the holder is described once.
// On win32 every rename/unlink is retried a few times because AV/indexer handles make EPERM/EBUSY/EACCES transient.
const LOCK_SUFFIX = '.rotate.lock';
const RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RETRY_DELAYS_MS = [20, 40, 70, 100]; // 5 attempts
const busyReported = new Set();
const sleepSync = ms => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* no sleep: retry at once */ } };

// If the lock helper cannot load, rotation is SKIPPED (never done unlocked: an unlocked rename sequence can shift another
// process's files) and the reason is reported once per process. Appends keep working; the log just is not rotated.
let ownedLock = null;
let ownedLockLoadError = null;
try { ownedLock = require('./lib/owned-lock'); } catch (err) { ownedLockLoadError = err; }
let lockLoadReported = false;
const missingDirReported = new Set();

function warn(o, msg) {
  try { (o && o.warn ? o.warn : s => process.stderr.write(s))(msg + '\n'); } catch { /* never throw from rotation path */ }
}

/** win32 only: bounded retry of a transient EPERM/EBUSY/EACCES; POSIX and every other code throws at once. */
function retryFs(op, o) {
  const platform = (o && o.platform) || process.platform;
  for (let i = 0; ; i++) {
    try { return op(); } catch (err) {
      if (platform !== 'win32' || !RETRY_CODES.has(String((err && err.code) || '')) || i >= RETRY_DELAYS_MS.length) throw err;
      ((o && o.sleep) || sleepSync)(RETRY_DELAYS_MS[i]);
    }
  }
}

/** stat, or null when the file is legitimately absent (ENOENT/ENOTDIR with an existing parent directory). A missing parent is reported, not silently treated as "nothing to rotate". */
function statIfPresent(file, f, o) {
  try { return f.statSync(file); } catch (err) {
    if (!err || (err.code !== 'ENOENT' && err.code !== 'ENOTDIR')) throw err;
    let parentIsDir = false;
    try { parentIsDir = f.statSync(path.dirname(file)).isDirectory(); } catch { /* parent missing or unreadable */ }
    if (!parentIsDir && !missingDirReported.has(file)) {
      missingDirReported.add(file); // once per path per process: this runs on every append
      warn(o, '[EVOKORE] Log rotation skipped for ' + file + ': its directory does not exist');
    }
    return null;
  }
}

/**
 * Rotate a log file when it exceeds maxBytes.
 * Keeps up to maxRotations numbered copies (.1, .2, ...).
 * Uses synchronous fs operations since this runs in a hook context. Never throws and never blocks:
 * a held `<file>.rotate.lock` skips this attempt.
 *
 * @param {string} filePath - Absolute path to the log file
 * @param {object} [opts]
 * @param {number} [opts.maxBytes=5242880] - Rotate when file exceeds this size
 * @param {number} [opts.maxRotations=3] - Number of rotated copies to keep
 * Test seams: opts.fs, opts.platform, opts.sleep(ms), opts.warn(text), opts.lockOptions (owned-lock identity/pid/now).
 */
function rotateIfNeeded(filePath, opts) {
  try {
    if (!filePath) return;

    const o = opts || {};
    const f = o.fs || fs;
    const maxBytes = o.maxBytes != null ? o.maxBytes : DEFAULT_MAX_BYTES;
    const maxRotations = o.maxRotations != null ? o.maxRotations : DEFAULT_MAX_ROTATIONS;

    const stat = statIfPresent(filePath, f, o);
    if (!stat || stat.size < maxBytes) return;

    const shift = () => {
      // Remove the oldest target first so sparse rotation sequences don't retain stale files.
      const oldest = `${filePath}.${maxRotations}`;
      if (statIfPresent(oldest, f, o)) retryFs(() => f.unlinkSync(oldest), o);

      // Shift existing rotated files: .2 -> .3, .1 -> .2
      for (let i = maxRotations - 1; i >= 1; i--) {
        const older = `${filePath}.${i}`;
        const newer = `${filePath}.${i + 1}`;
        if (statIfPresent(older, f, o)) retryFs(() => f.renameSync(older, newer), o);
      }

      // Rotate current file to .1
      retryFs(() => f.renameSync(filePath, `${filePath}.1`), o);
    };
    // Re-stat under the lock: a rotation that finished while we waited/raced has already shrunk the file.
    const rotateIfStillBig = () => {
      const again = statIfPresent(filePath, f, o);
      if (again && again.size >= maxBytes) shift();
    };

    const lib = o.ownedLock !== undefined ? o.ownedLock : ownedLock; // test seam: opts.ownedLock (null simulates a failed load)
    if (!lib) {
      if (!lockLoadReported) {
        lockLoadReported = true;
        const why = (o.ownedLock === null ? 'injected failure' : ownedLockLoadError && ownedLockLoadError.message) || 'unknown error';
        warn(o, '[EVOKORE] Log rotation disabled for this process: the lock helper (scripts/lib/owned-lock.js) did not load (' + why
          + '). Logs are not rotated without the lock; reinstall or restore that file.');
      }
      return;
    }
    const lockFile = filePath + LOCK_SUFFIX;
    // Rotation runs inside hooks (10 s budget): the start-time probe gets the short hook timeout, not the lock code's default.
    const probeTimeoutMs = lib.HOOK_PROBE_TIMEOUT_MS;
    const lockOpts = { probeTimeoutMs, ...o.lockOptions, fs: f, platform: o.platform, sleep: o.sleep, label: 'Log rotation lock' };
    const result = lib.withLockSync(lockFile, 'rotate', rotateIfStillBig, lockOpts);
    if (!result.acquired && !busyReported.has(lockFile)) {
      busyReported.add(lockFile);
      // Recovery for a crashed holder is manual by design (X2): run the printed --break-lock command, or delete the lock file
      // after checking the holder is really gone. Nothing here ever breaks it automatically.
      warn(o, '[EVOKORE] Log rotation skipped for ' + filePath + ' (no takeover; retried on a later write):\n'
        + lib.describeBusy(lockFile, { label: 'Log rotation lock', breakCommand: lib.breakCommandFor(lockFile) }, lockOpts));
    }
  } catch (err) {
    try {
      process.stderr.write('[EVOKORE] Log rotation error for ' + filePath + ': ' + (err && err.message || String(err)) + '\n');
    } catch { /* final safety net — never throw from rotation path */ }
  }
}

/**
 * Prune old session files (replay/evidence JSONL) from a sessions directory.
 * Deletes files older than maxAgeDays or exceeding maxFiles count (oldest first).
 *
 * @param {string} sessionsDir - Absolute path to the sessions directory
 * @param {object} [opts]
 * @param {number} [opts.maxAgeDays=30] - Delete files older than this many days
 * @param {number} [opts.maxFiles=100] - Keep at most this many session files
 */
function pruneOldSessions(sessionsDir, opts) {
  try {
    if (!sessionsDir) return;
    // A missing sessions directory is a silent no-op by design: pruning has nothing to remove, and unlike rotation it never
    // reads or rewrites a live log, so an unreadable-parent case has no data to protect and needs no once-per-path warning.
    if (!fs.existsSync(sessionsDir)) return;

    const maxAgeDays = (opts && opts.maxAgeDays != null) ? opts.maxAgeDays : DEFAULT_MAX_AGE_DAYS;
    const maxFiles = (opts && opts.maxFiles != null) ? opts.maxFiles : DEFAULT_MAX_FILES;

    const cutoff = Date.now() - (maxAgeDays * 24 * 60 * 60 * 1000);

    // List session-related files (replay and evidence JSONL)
    const entries = fs.readdirSync(sessionsDir)
      .filter(name => /-(replay|evidence)\.jsonl$/.test(name))
      .map(name => {
        const fullPath = path.join(sessionsDir, name);
        try {
          const stat = fs.statSync(fullPath);
          return { name, fullPath, mtimeMs: stat.mtimeMs };
        } catch (err) {
          try {
            process.stderr.write('[EVOKORE] Log rotation error for ' + fullPath + ': ' + (err && err.message || String(err)) + '\n');
          } catch { /* final safety net — never throw from rotation path */ }
          return null;
        }
      })
      .filter(Boolean);

    // Sort oldest first
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs);

    // Pass 1: delete files older than maxAgeDays
    const remaining = [];
    for (const entry of entries) {
      if (entry.mtimeMs < cutoff) {
        try { retryFs(() => fs.unlinkSync(entry.fullPath), opts); } catch (err) {
          try {
            process.stderr.write('[EVOKORE] Log rotation error for ' + entry.fullPath + ': ' + (err && err.message || String(err)) + '\n');
          } catch { /* final safety net — never throw from rotation path */ }
        }
      } else {
        remaining.push(entry);
      }
    }

    // Pass 2: if still over maxFiles, delete oldest until within limit
    while (remaining.length > maxFiles) {
      const victim = remaining.shift();
      try { retryFs(() => fs.unlinkSync(victim.fullPath), opts); } catch (err) {
        try {
          process.stderr.write('[EVOKORE] Log rotation error for ' + victim.fullPath + ': ' + (err && err.message || String(err)) + '\n');
        } catch { /* final safety net — never throw from rotation path */ }
      }
    }
  } catch (err) {
    try {
      process.stderr.write('[EVOKORE] Log rotation error for ' + sessionsDir + ': ' + (err && err.message || String(err)) + '\n');
    } catch { /* final safety net — never throw from rotation path */ }
  }
}

module.exports = {
  rotateIfNeeded,
  pruneOldSessions,
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_ROTATIONS,
  DEFAULT_MAX_AGE_DAYS,
  DEFAULT_MAX_FILES,
  LOCK_SUFFIX
};
