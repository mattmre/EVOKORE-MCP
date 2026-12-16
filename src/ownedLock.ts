/**
 * Typed wrapper over scripts/lib/owned-lock.js (WP-K, S6-5 / S9-07, owner decision X2): ONE implementation shared by the
 * CommonJS hooks/CLIs and the TS runtime. A busy lock is described (holder pid, start token, nonce, liveness) and is only
 * ever broken by hand with `--break-lock <nonce>`; there is no automatic takeover. See the module header for the contract.
 */
export interface LockOwner { pid: number; nonce: string; startedAt: number; operation: string; processStart: string | null }
export interface LockHandle { path: string; owner: LockOwner; release(): boolean }
export interface HolderStatus { alive: boolean; reason: "dead" | "pid-reused" | "same-process" | "no-start-recorded" | "start-unknown" }
export interface LockInfo {
  path: string; exists: boolean; parentMissing: boolean;
  id?: string; corrupt?: boolean; owner?: LockOwner | null; pid?: number | null; processStart?: string | null;
  startedAt?: number | null; operation?: string | null; mtimeMs?: number; ageMs?: number; holder?: HolderStatus | null;
}
export interface LockEnv { platform?: NodeJS.Platform; fs?: unknown; sleep?: (ms: number) => void; now?: () => number; pid?: number; kill?: (pid: number, signal: 0) => void; env?: NodeJS.ProcessEnv; identity?: unknown }
export interface BreakResult { broken: true; path: string; id: string; owner: LockOwner | null; holder: HolderStatus | null; forced: boolean }
export interface OwnedLockModule {
  OwnedLockError: new (code: string, message: string, details?: unknown) => Error & { code: string; details?: unknown };
  tryAcquire(lockFile: string, operation?: string, options?: LockEnv): LockHandle | null;
  describe(lockFile: string, options?: LockEnv): LockInfo;
  describeBusy(lockFile: string, config?: { label?: string; breakCommand?: string }, options?: LockEnv): string;
  breakLock(lockFile: string, nonce: string, options?: LockEnv & { force?: boolean; graceMs?: number }): BreakResult;
  breakCommandFor(lockFile: string): string;
}
interface ProcessIdentityModule {
  getProcessStart(pid: number, options?: Record<string, unknown>): string | null;
  isProcessAlive(pid: number, options?: Record<string, unknown>): boolean;
  holderStatus(pid: number, processStart: string | null | undefined, options?: Record<string, unknown>): HolderStatus;
  isSameProcessAlive(pid: number, processStart: string | null | undefined, options?: Record<string, unknown>): boolean;
}

// Kept outside dist (like scripts/hitl-state-lock.js) so the scripts and dist/*.js resolve one implementation.
export const ownedLock = require("../scripts/lib/owned-lock") as OwnedLockModule;
export const processIdentity = require("../scripts/lib/process-identity") as ProcessIdentityModule;
export const getProcessStart = processIdentity.getProcessStart;
export const holderStatus = processIdentity.holderStatus;
export const isSameProcessAlive = processIdentity.isSameProcessAlive;
