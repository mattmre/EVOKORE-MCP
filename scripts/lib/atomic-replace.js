'use strict';
/**
 * Atomic write-then-rename for the CommonJS scripts (W0-c, S8-11). Twin of src/atomicReplace.ts (kept in step by
 * tests/integration/atomic-replace.test.ts, which runs one table against both). The tmp lives in the SAME
 * directory under a unique pid+random name. win32 ONLY retries a transient EPERM/EACCES/EBUSY on the rename/read
 * with bounded backoff (10 tries, 5..400 ms, ~1.4 s); the POSIX retry branch is never taken. `platform`, `fs`,
 * `fsp`, `sleep` and `sleepAsync` are injectable so both branches run on every host.
 */
const fs = require('fs');
const path = require('path');
const { randomBytes } = require('crypto');

const RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RETRY_ATTEMPTS = 10;
const RETRY_DELAYS_MS = Array.from({ length: RETRY_ATTEMPTS - 1 }, (_, i) => Math.min(5 << i, 400));

const retryable = (e, platform) => (platform || process.platform) === 'win32' && RETRY_CODES.has(String((e && e.code) || ''));
const syncFs = o => ({ ...fs, ...(o && o.fs) });
const asyncFs = o => ({ ...fs.promises, ...(o && o.fsp) });
const sleepSync = ms => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
const sleepAsyncDefault = ms => new Promise(resolve => setTimeout(resolve, ms));

const uniqueTmpPath = target => path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);

function retrySync(op, o) {
  for (let i = 0; ; i++) {
    try { return op(); } catch (e) {
      if (i >= RETRY_ATTEMPTS - 1 || !retryable(e, o && o.platform)) throw e;
      ((o && o.sleep) || sleepSync)(RETRY_DELAYS_MS[i]);
    }
  }
}
async function retryAsync(op, o) {
  for (let i = 0; ; i++) {
    try { return await op(); } catch (e) {
      if (i >= RETRY_ATTEMPTS - 1 || !retryable(e, o && o.platform)) throw e;
      await ((o && o.sleepAsync) || sleepAsyncDefault)(RETRY_DELAYS_MS[i]);
    }
  }
}

/**
 * Replace-by-rename, same outcome on every OS. POSIX renames over a read-only destination file; win32 refuses it with EPERM
 * (the read-only attribute, which Node reports as a mode without 0o200). So on win32 ONLY, an EPERM whose destination is
 * read-only clears the attribute once (chmod 0o666) and renames again; the new file already carries the caller's finalMode
 * (fchmod on the tmp), so a read-only config stays read-only. If the replace still fails, the attribute is put back and the
 * error is rethrown. Any other EPERM/EACCES/EBUSY (AV, indexer) takes the ordinary bounded retry.
 */
const READ_ONLY_CLEARED_MODE = 0o666;
const isReadOnly = mode => (mode & 0o200) === 0;
const codeOf = e => String((e && e.code) || '');
function renameOverSync(f, tmp, target, o) {
  let restore;
  const attempt = () => {
    try { f.renameSync(tmp, target); } catch (e) {
      if (restore !== undefined || ((o && o.platform) || process.platform) !== 'win32' || codeOf(e) !== 'EPERM') throw e;
      let mode;
      try { mode = f.statSync(target).mode; } catch { throw e; }
      if (!isReadOnly(mode)) throw e;
      f.chmodSync(target, READ_ONLY_CLEARED_MODE); restore = mode & 0o777;
      f.renameSync(tmp, target);
    }
  };
  try { retrySync(attempt, o); } catch (e) {
    if (restore !== undefined) try { f.chmodSync(target, restore); } catch { /* best effort: the rename error is the one to report */ }
    throw e;
  }
}
async function renameOver(f, tmp, target, o) {
  let restore;
  const attempt = async () => {
    try { await f.rename(tmp, target); } catch (e) {
      if (restore !== undefined || ((o && o.platform) || process.platform) !== 'win32' || codeOf(e) !== 'EPERM') throw e;
      let mode;
      try { mode = (await f.stat(target)).mode; } catch { throw e; }
      if (!isReadOnly(mode)) throw e;
      await f.chmod(target, READ_ONLY_CLEARED_MODE); restore = mode & 0o777;
      await f.rename(tmp, target);
    }
  };
  try { await retryAsync(attempt, o); } catch (e) {
    if (restore !== undefined) try { await f.chmod(target, restore); } catch { /* best effort: the rename error is the one to report */ }
    throw e;
  }
}

const renameRetrySync = (from, to, o) => { const f = syncFs(o); retrySync(() => f.renameSync(from, to), o); };
const renameRetry = async (from, to, o) => { const f = asyncFs(o); await retryAsync(() => f.rename(from, to), o); };
const unlinkRetrySync = (file, o) => { const f = syncFs(o); retrySync(() => f.unlinkSync(file), o); };
const readFileRetrySync = (file, encoding, o) => { const f = syncFs(o); return retrySync(() => (encoding ? f.readFileSync(file, encoding) : f.readFileSync(file)), o); };
const readFileRetry = async (file, encoding, o) => { const f = asyncFs(o); return retryAsync(() => (encoding ? f.readFile(file, encoding) : f.readFile(file)), o); };

function fsyncDirSync(dir, o) {
  if (((o && o.platform) || process.platform) === 'win32') return;
  const f = syncFs(o); let fd;
  try { fd = f.openSync(dir, 'r'); f.fsyncSync(fd); } finally { if (fd !== undefined) f.closeSync(fd); }
}

function atomicReplaceSync(target, data, o) {
  const f = syncFs(o), tmp = (o && o.tmpPath) || uniqueTmpPath(target);
  let fd, created = false; // `created`: never unlink a tmp this call did not create (EEXIST on a caller-supplied tmpPath)
  try {
    fd = !o || o.mode === undefined ? f.openSync(tmp, 'wx') : f.openSync(tmp, 'wx', o.mode);
    created = true;
    f.writeFileSync(fd, data);
    if (o && o.finalMode !== undefined) f.fchmodSync(fd, o.finalMode);
    if (o && o.fsync) f.fsyncSync(fd);
    f.closeSync(fd); fd = undefined;
    if (o && o.beforeRename) o.beforeRename(tmp);
    renameOverSync(f, tmp, target, o);
  } catch (e) {
    if (fd !== undefined) try { f.closeSync(fd); } catch { /* ignore */ }
    if (created && !(o && o.keepTmp)) try { f.unlinkSync(tmp); } catch { /* best effort: the write error is the one to report */ }
    throw e;
  }
  if (o && (o.fsyncDir !== undefined ? o.fsyncDir : o.fsync)) fsyncDirSync(path.dirname(target), o);
}

async function atomicReplace(target, data, o) {
  const f = asyncFs(o), tmp = (o && o.tmpPath) || uniqueTmpPath(target);
  let handle, created = false;
  try {
    handle = !o || o.mode === undefined ? await f.open(tmp, 'wx') : await f.open(tmp, 'wx', o.mode);
    created = true;
    await handle.writeFile(data);
    if (o && o.finalMode !== undefined) await handle.chmod(o.finalMode);
    if (o && o.fsync) await handle.sync();
    await handle.close(); handle = undefined;
    if (o && o.beforeRename) o.beforeRename(tmp);
    await renameOver(f, tmp, target, o);
  } catch (e) {
    if (handle) try { await handle.close(); } catch { /* ignore */ }
    if (created && !(o && o.keepTmp)) try { await f.unlink(tmp); } catch { /* best effort: the write error is the one to report */ }
    throw e;
  }
  if (o && (o.fsyncDir !== undefined ? o.fsyncDir : o.fsync)) fsyncDirSync(path.dirname(target), o);
}

module.exports = {
  atomicReplaceSync, atomicReplace, renameRetrySync, renameRetry, unlinkRetrySync, readFileRetrySync, readFileRetry, uniqueTmpPath,
  RETRY_CODES, RETRY_ATTEMPTS, RETRY_DELAYS_MS,
  // src/atomicReplace.ts exports retryAsync (the generic async retry loop); the twins must expose the same surface.
  retryAsync,
};
