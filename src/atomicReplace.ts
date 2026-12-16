import fs from "fs";
import * as path from "path";
import { randomBytes } from "crypto";

/**
 * Atomic write-then-rename shared by every state writer (W0-c, S8-11). The tmp file lives in the SAME directory
 * (rename must not cross a volume), under a unique pid+random name, so concurrent writers never share it.
 * On win32 ONLY a rename/read can fail transiently (EPERM/EACCES/EBUSY while AV, an indexer or a reader holds the
 * file), so it is retried with bounded backoff; on POSIX the retry branch is never taken. `platform`, `fs`, `fsp`
 * and `sleep` are injectable so both branches run on every host. Twin of scripts/lib/atomic-replace.js (parity
 * test: tests/integration/atomic-replace.test.ts).
 */
export type AtomicData = string | Uint8Array;
export interface AtomicSyncFs {
  openSync: typeof fs.openSync; writeFileSync: typeof fs.writeFileSync; fsyncSync: typeof fs.fsyncSync;
  closeSync: typeof fs.closeSync; fchmodSync: typeof fs.fchmodSync; renameSync: typeof fs.renameSync; unlinkSync: typeof fs.unlinkSync;
  readFileSync: typeof fs.readFileSync; statSync: typeof fs.statSync; chmodSync: typeof fs.chmodSync;
}
export interface AtomicAsyncFs {
  open: typeof fs.promises.open; rename: typeof fs.promises.rename; unlink: typeof fs.promises.unlink;
  readFile: typeof fs.promises.readFile; stat: typeof fs.promises.stat; chmod: typeof fs.promises.chmod;
}
export interface AtomicReplaceOptions {
  /** Mode for the tmp (hence the target) file; omitted keeps the process default. */
  mode?: number;
  /** fchmod applied to the open tmp after the write and before the fsync (BlobStore: read-only 0o400). */
  finalMode?: number;
  /** fsync the tmp before the rename, and (POSIX only) the directory after it; a failing fsync throws. */
  fsync?: boolean;
  /** Override the directory fsync only (default: follows `fsync`). */
  fsyncDir?: boolean;
  /** Leave the tmp on a failed write/rename (BlobStore keeps orphans for inspection). */
  keepTmp?: boolean;
  /** Runs after the tmp is written and closed, before the rename (chmod, verification). */
  beforeRename?: (tmp: string) => void;
  platform?: NodeJS.Platform;
  fs?: Partial<AtomicSyncFs>;
  fsp?: Partial<AtomicAsyncFs>;
  sleep?: (ms: number) => void;
  sleepAsync?: (ms: number) => Promise<void>;
  /** Fixed tmp name (tests); default is unique per call. */
  tmpPath?: string;
}

export const RETRY_CODES: ReadonlySet<string> = new Set(["EPERM", "EACCES", "EBUSY"]);
export const RETRY_ATTEMPTS = 10;
/** 9 waits between 10 tries: 5,10,20,40,80,160,320,400,400 ms (~1.4 s) */
export const RETRY_DELAYS_MS: readonly number[] = Array.from({ length: RETRY_ATTEMPTS - 1 }, (_, i) => Math.min(5 << i, 400));

const code = (e: unknown): string => String((e as NodeJS.ErrnoException | undefined)?.code ?? "");
const retryable = (e: unknown, platform: NodeJS.Platform | undefined): boolean => (platform ?? process.platform) === "win32" && RETRY_CODES.has(code(e));
const syncFs = (o?: AtomicReplaceOptions): AtomicSyncFs => ({ ...fs, ...o?.fs }) as AtomicSyncFs;
const asyncFs = (o?: AtomicReplaceOptions): AtomicAsyncFs => ({ ...fs.promises, ...o?.fsp }) as AtomicAsyncFs;
const sleepSync = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
const sleepAsyncDefault = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

export function uniqueTmpPath(target: string): string {
  return path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
}

function retrySync<T>(op: () => T, o?: AtomicReplaceOptions): T {
  for (let i = 0; ; i++) {
    try { return op(); } catch (e) {
      if (i >= RETRY_ATTEMPTS - 1 || !retryable(e, o?.platform)) throw e;
      (o?.sleep ?? sleepSync)(RETRY_DELAYS_MS[i]);
    }
  }
}
/** The shared bounded win32 retry for any async fs op (unlink in FileSessionStore); a non-retryable error or the last one is rethrown unchanged. */
export async function retryAsync<T>(op: () => Promise<T>, o?: AtomicReplaceOptions): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await op(); } catch (e) {
      if (i >= RETRY_ATTEMPTS - 1 || !retryable(e, o?.platform)) throw e;
      await (o?.sleepAsync ?? sleepAsyncDefault)(RETRY_DELAYS_MS[i]);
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
const isReadOnly = (mode: number): boolean => (mode & 0o200) === 0;
function renameOverSync(f: AtomicSyncFs, tmp: string, target: string, o?: AtomicReplaceOptions): void {
  let restore: number | undefined;
  const attempt = (): void => {
    try { f.renameSync(tmp, target); } catch (e) {
      if (restore !== undefined || (o?.platform ?? process.platform) !== "win32" || code(e) !== "EPERM") throw e;
      let mode: number;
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
async function renameOver(f: AtomicAsyncFs, tmp: string, target: string, o?: AtomicReplaceOptions): Promise<void> {
  let restore: number | undefined;
  const attempt = async (): Promise<void> => {
    try { await f.rename(tmp, target); } catch (e) {
      if (restore !== undefined || (o?.platform ?? process.platform) !== "win32" || code(e) !== "EPERM") throw e;
      let mode: number;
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

/** rename with the win32-only bounded retry; the last error is rethrown unchanged. */
export function renameRetrySync(from: string, to: string, o?: AtomicReplaceOptions): void { const f = syncFs(o); retrySync(() => f.renameSync(from, to), o); }
export async function renameRetry(from: string, to: string, o?: AtomicReplaceOptions): Promise<void> { const f = asyncFs(o); await retryAsync(() => f.rename(from, to), o); }
/** unlink with the same win32-only bounded retry (an AV scan or indexer can hold a freshly written file); the last error is rethrown unchanged. */
export function unlinkRetrySync(file: string, o?: AtomicReplaceOptions): void { const f = syncFs(o); retrySync(() => f.unlinkSync(file), o); }
/** readFile with the win32-only bounded retry for a transient EPERM/EACCES/EBUSY; ENOENT and friends throw at once. */
export function readFileRetrySync(file: string, encoding: BufferEncoding, o?: AtomicReplaceOptions): string;
export function readFileRetrySync(file: string, encoding?: null, o?: AtomicReplaceOptions): Buffer;
export function readFileRetrySync(file: string, encoding?: BufferEncoding | null, o?: AtomicReplaceOptions): string | Buffer {
  const f = syncFs(o); return retrySync(() => (encoding ? f.readFileSync(file, encoding) : f.readFileSync(file)), o);
}
export async function readFileRetry(file: string, encoding: BufferEncoding, o?: AtomicReplaceOptions): Promise<string>;
export async function readFileRetry(file: string, encoding?: null, o?: AtomicReplaceOptions): Promise<Buffer>;
export async function readFileRetry(file: string, encoding?: BufferEncoding | null, o?: AtomicReplaceOptions): Promise<string | Buffer> {
  const f = asyncFs(o); return retryAsync<string | Buffer>(async () => (encoding ? f.readFile(file, encoding) : f.readFile(file)), o);
}

function fsyncDirSync(dir: string, o?: AtomicReplaceOptions): void {
  if ((o?.platform ?? process.platform) === "win32") return;
  const f = syncFs(o); let fd: number | undefined;
  try { fd = f.openSync(dir, "r"); f.fsyncSync(fd); } finally { if (fd !== undefined) f.closeSync(fd); }
}

export function atomicReplaceSync(target: string, data: AtomicData, o?: AtomicReplaceOptions): void {
  const f = syncFs(o), tmp = o?.tmpPath ?? uniqueTmpPath(target);
  let fd: number | undefined, created = false; // `created`: never unlink a tmp this call did not create (EEXIST on a caller-supplied tmpPath)
  try {
    fd = o?.mode === undefined ? f.openSync(tmp, "wx") : f.openSync(tmp, "wx", o.mode);
    created = true;
    f.writeFileSync(fd, data);
    if (o?.finalMode !== undefined) f.fchmodSync(fd, o.finalMode);
    if (o?.fsync) f.fsyncSync(fd);
    f.closeSync(fd); fd = undefined;
    o?.beforeRename?.(tmp);
    renameOverSync(f, tmp, target, o);
  } catch (e) {
    if (fd !== undefined) try { f.closeSync(fd); } catch { /* ignore */ }
    if (created && !o?.keepTmp) try { f.unlinkSync(tmp); } catch { /* best effort: the write error is the one to report */ }
    throw e;
  }
  if (o?.fsyncDir ?? o?.fsync) fsyncDirSync(path.dirname(target), o);
}

export async function atomicReplace(target: string, data: AtomicData, o?: AtomicReplaceOptions): Promise<void> {
  const f = asyncFs(o), tmp = o?.tmpPath ?? uniqueTmpPath(target);
  let handle: fs.promises.FileHandle | undefined, created = false;
  try {
    handle = o?.mode === undefined ? await f.open(tmp, "wx") : await f.open(tmp, "wx", o.mode);
    created = true;
    await handle.writeFile(data);
    if (o?.finalMode !== undefined) await handle.chmod(o.finalMode);
    if (o?.fsync) await handle.sync();
    await handle.close(); handle = undefined;
    o?.beforeRename?.(tmp);
    await renameOver(f, tmp, target, o);
  } catch (e) {
    if (handle) try { await handle.close(); } catch { /* ignore */ }
    if (created && !o?.keepTmp) try { await f.unlink(tmp); } catch { /* best effort: the write error is the one to report */ }
    throw e;
  }
  if (o?.fsyncDir ?? o?.fsync) fsyncDirSync(path.dirname(target), o);
}
