import fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { ownedLock } from "./ownedLock";
import { BIGINT, sameFileId } from "./fileIdentity";

export type NativeLock = { tryLock: (fd: number) => boolean; unlock: (fd: number) => void };
let native: NativeLock | undefined;
function implementation(): NativeLock {
  if (native) return native;
  const koffi = require("koffi") as typeof import("koffi");
  if (process.platform === "linux" || process.platform === "darwin") {
    const library = koffi.load(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : null);
    const flock = library.func("int flock(int fd, int operation)");
    native = {
      tryLock: fd => {
        if (flock(fd, 2 | 4) === 0) return true;
        const errno = koffi.errno();
        if (errno === 11 || errno === 35 || errno === 4) return false;
        throw new Error(`Session file lock failed: errno ${errno}`);
      },
      unlock: fd => { if (flock(fd, 8) !== 0) throw new Error("Session file unlock failed"); },
    };
  } else if (process.platform === "win32") {
    const node = koffi.load(null);
    const handle = node.func("void *uv_get_osfhandle(int fd)");
    const kernel = koffi.load("kernel32.dll");
    const lock = kernel.func("int __stdcall LockFile(void *handle, uint32_t offsetLow, uint32_t offsetHigh, uint32_t lengthLow, uint32_t lengthHigh)");
    const unlock = kernel.func("int __stdcall UnlockFile(void *handle, uint32_t offsetLow, uint32_t offsetHigh, uint32_t lengthLow, uint32_t lengthHigh)");
    const lastError = kernel.func("uint32_t __stdcall GetLastError()");
    native = {
      tryLock: fd => {
        if (lock(handle(fd), 0, 0, 1, 0)) return true;
        const code = lastError();
        if (code === 33) return false;
        throw new Error(`Session file lock failed: Windows error ${code}`);
      },
      unlock: fd => { if (!unlock(handle(fd), 0, 0, 1, 0)) throw new Error("Session file unlock failed"); },
    };
  } else throw new Error("Native session file locking is unavailable on this platform");
  return native;
}

export interface SessionFileLockOptions {
  /** Native kernel-lock loader (default: koffi flock/LockFile). Tests inject a throwing loader to exercise the fallback. */
  loadNative?: () => NativeLock;
  /** Receives the one-time fallback warning (default: stderr). */
  warn?: (message: string) => void;
}
export const FALLBACK_LOCK_SUFFIX = ".excl";
let fallbackWarned = false;
/** Test hook: lets the once-per-process fallback warning be observed again. */
export function resetSessionLockFallbackWarning(): void { fallbackWarned = false; }

/**
 * koffi is unavailable (no prebuilt binary for this platform, or it failed to load): fall back to an O_EXCL owner-record
 * lockfile `<path>.excl` (scripts/lib/owned-lock.js). Same exclusion within a healthy host, but WEAKER on a crash: a
 * killed holder leaves the file (kernel locks vanish with the process, this does not). Per owner decision X2 it is never
 * taken over automatically; the timeout error carries the holder and the exact `--break-lock <nonce>` command.
 * All processes sharing a store must use the same mode: a koffi process and a fallback process do NOT exclude each other.
 */
async function acquireFallback(filePath: string, timeoutMs: number, reason: string, options: SessionFileLockOptions): Promise<() => Promise<void>> {
  if (!fallbackWarned) {
    fallbackWarned = true;
    (options.warn ?? ((m: string) => process.stderr.write(m + "\n")))(
      `[EVOKORE] WARNING: native session file locking unavailable (${reason}); using O_EXCL lockfiles (${FALLBACK_LOCK_SUFFIX}). ` +
      "A crashed holder leaves its lockfile behind: it is reported with its nonce and never removed automatically.");
  }
  const lockFile = filePath + FALLBACK_LOCK_SUFFIX;
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const handle = ownedLock.tryAcquire(lockFile, "session-file-lock");
    if (handle) {
      let released = false;
      return async () => {
        if (released) return;
        released = true;
        if (!handle.release()) throw new Error(`Session file lock ownership could not be verified during release: ${lockFile}`);
      };
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      throw new Error("Session file lock timeout\n" + ownedLock.describeBusy(lockFile, { label: "Session file lock", breakCommand: ownedLock.breakCommandFor(lockFile) }));
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(10, remaining)));
  }
}

/** Persistent lock inode: never unlink it. Kernel ownership ends on close/crash. Falls back to an owner-record O_EXCL lockfile when koffi is unavailable. */
export async function acquireSessionFileLock(filePath: string, timeoutMs = 5000, options: SessionFileLockOptions = {}): Promise<() => Promise<void>> {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) throw new Error("Invalid session lock timeout");
  let lock: NativeLock;
  try { lock = options.loadNative ? options.loadNative() : implementation(); } catch (error) {
    return acquireFallback(filePath, timeoutMs, error instanceof Error ? error.message.split("\n")[0] : String(error), options);
  }
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const fd = await fs.open(filePath, constants.O_CREAT | constants.O_RDWR | (constants.O_NOFOLLOW ?? 0), 0o600);
  let acquired = false;
  try {
    const identity = await fd.stat(BIGINT);
    const verify = async () => {
      const current = await fs.lstat(filePath, BIGINT);
      if (!identity.isFile() || !current.isFile() || !sameFileId(current, identity)) throw new Error("Session lock identity changed");
    };
    await verify();
    const deadline = performance.now() + timeoutMs;
    for (;;) {
      if (lock.tryLock(fd.fd)) { acquired = true; break; }
      const remaining = deadline - performance.now();
      if (remaining <= 0) throw new Error("Session file lock timeout");
      await new Promise(resolve => setTimeout(resolve, Math.min(10, remaining)));
    }
    await verify();
    let released = false;
    return async () => {
      if (released) return;
      released = true;
      try { lock.unlock(fd.fd); } finally { await fd.close(); }
    };
  } catch (error) {
    try { if (acquired) lock.unlock(fd.fd); } finally { await fd.close(); }
    throw error;
  }
}
