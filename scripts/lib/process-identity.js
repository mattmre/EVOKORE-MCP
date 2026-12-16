'use strict';
/**
 * Process identity for PID-reuse-safe lock/claim liveness (WP-K, S6-5 / S9-07, owner decision X2).
 * A bare pid is not an identity: the OS recycles them. The identity is pid + a process START TOKEN, recorded in the owner
 * record when the lock is taken and compared when it is inspected. One design, one mechanism per OS:
 *   linux  `linux:<boot_id>:<starttime>`   /proc/<pid>/stat field 22 (clock ticks since boot) + /proc/sys/kernel/random/boot_id
 *   darwin `darwin:<lstart>`               /bin/ps -o lstart= -p <pid>  (LC_ALL=C, absolute path, no shell)
 *   win32  `win32:<ticks>`                 kernel32 GetProcessTimes via koffi (creation FILETIME -> .NET ticks); if koffi is
 *                                          unavailable, the absolute-path Windows PowerShell `(Get-Process -Id n).StartTime.ToUniversalTime().Ticks`
 * A token that cannot be read is `null`, never a guess: holderStatus() then says "start unknown" and the caller must
 * treat the holder as alive (the safe answer for a lock). Nothing here ever decides to take a lock over.
 * `platform`, `fs`, `exec`, `kill`, `env`, `koffiStart` are injectable so every branch runs on every host.
 */
const nodeFs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const FILETIME_TO_TICKS = 504911232000000000n; // 1601-01-01 -> 0001-01-01, in 100 ns units
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const pidOk = pid => Number.isSafeInteger(pid) && pid > 0;
const platformOf = o => (o && o.platform) || process.platform;

// Two budgets for the one slow probe (the PowerShell/ps fallback): lock code may wait out a busy or briefly unresponsive host;
// a hook must answer inside its 10 s budget, so hook callers pass HOOK_PROBE_TIMEOUT_MS as `probeTimeoutMs`. A timeout is
// never a guess: the token is null and the holder is treated as alive.
const DEFAULT_PROBE_TIMEOUT_MS = 15000;
const HOOK_PROBE_TIMEOUT_MS = 4000;
const probeTimeout = ms => (Number.isFinite(ms) && ms > 0 ? ms : DEFAULT_PROBE_TIMEOUT_MS);
/** The production probe executor over an injectable execFileSync (tests inject a spy to see the options it receives). */
const makeDefaultExec = execFile => (file, args, env, timeoutMs) => execFile(file, args, {
  encoding: 'utf8', shell: false, windowsHide: true, timeout: probeTimeout(timeoutMs), maxBuffer: 1 << 20, stdio: ['ignore', 'pipe', 'ignore'], env,
});
const defaultExec = makeDefaultExec(execFileSync);

function systemRoot(env) {
  const root = env.SystemRoot || env.SYSTEMROOT || env.windir || env.WINDIR;
  return root && path.win32.isAbsolute(root) ? root : null;
}

let koffiState; // undefined = untried, null = unavailable, object = bound functions
function koffiFunctions() {
  if (koffiState !== undefined) return koffiState;
  try {
    const koffi = require('koffi');
    const kernel = koffi.load('kernel32.dll');
    const T = 'EvokoreProcessIdentityFILETIME';
    koffi.struct(T, { lo: 'uint32_t', hi: 'uint32_t' });
    koffiState = {
      open: kernel.func('void *__stdcall OpenProcess(uint32_t access, int inherit, uint32_t pid)'),
      close: kernel.func('int __stdcall CloseHandle(void *handle)'),
      times: kernel.func('int __stdcall GetProcessTimes(void *handle, _Out_ ' + T + ' *created, _Out_ ' + T + ' *exited, _Out_ ' + T + ' *kernelTime, _Out_ ' + T + ' *userTime)'),
    };
  } catch { koffiState = null; }
  return koffiState;
}

/** Creation time of `pid` as .NET ticks (string) via GetProcessTimes, or null when koffi/the process is unavailable. */
function win32KoffiStart(pid) {
  const native = koffiFunctions();
  if (!native) return null;
  const handle = native.open(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
  if (!handle) return null;
  try {
    const created = {}, exited = {}, kernelTime = {}, userTime = {};
    if (!native.times(handle, created, exited, kernelTime, userTime)) return null;
    const filetime = (BigInt(created.hi >>> 0) << 32n) | BigInt(created.lo >>> 0);
    return filetime === 0n ? null : String(filetime + FILETIME_TO_TICKS);
  } finally { native.close(handle); }
}

function linuxStart(pid, o) {
  const fs = (o && o.fs) || nodeFs;
  let stat;
  try { stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8'); } catch { return null; }
  // `pid (comm) state ppid ...`: comm may contain spaces and ')', so split after the LAST ')'. starttime is field 22.
  const close = stat.lastIndexOf(')');
  if (close === -1) return null;
  const fields = stat.slice(close + 2).split(' ');
  const start = fields[19];
  if (!/^\d+$/.test(start || '')) return null;
  let boot = '';
  try { boot = String(fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8')).trim(); } catch { /* boot id is an extra guard only */ }
  return 'linux:' + boot + ':' + start;
}

function darwinStart(pid, o) {
  const exec = (o && o.exec) || defaultExec;
  try {
    const out = String(exec('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { ...process.env, LC_ALL: 'C' }, o && o.probeTimeoutMs)).trim();
    return out ? 'darwin:' + out.replace(/\s+/g, ' ') : null;
  } catch { return null; }
}

function win32Start(pid, o) {
  const koffiStart = (o && o.koffiStart !== undefined) ? o.koffiStart : win32KoffiStart;
  if (koffiStart) {
    try { const ticks = koffiStart(pid); if (ticks) return 'win32:' + ticks; } catch { /* fall through to PowerShell */ }
  }
  const root = systemRoot((o && o.env) || process.env);
  if (!root) return null;
  const exec = (o && o.exec) || defaultExec;
  try {
    const script = '(Get-Process -Id ' + pid + ' -ErrorAction Stop).StartTime.ToUniversalTime().Ticks';
    const out = String(exec(path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], (o && o.env) || process.env, o && o.probeTimeoutMs)).trim();
    return /^\d+$/.test(out) ? 'win32:' + out : null;
  } catch { return null; }
}

/** The start token of `pid`, or null when it cannot be read (process gone, no permission, mechanism unavailable). */
function getProcessStart(pid, o) {
  if (!pidOk(pid)) return null;
  // Our own start token never changes: memoise it (only for the real mechanism, never for an injected one) so a lock
  // acquire does not pay a PowerShell spawn when koffi is unavailable on win32.
  const real = !o || (!o.platform && !o.fs && !o.exec && !o.env && o.koffiStart === undefined);
  if (real && pid === process.pid && ownStart !== undefined) return ownStart;
  const platform = platformOf(o);
  let token = null;
  if (platform === 'linux') token = linuxStart(pid, o);
  else if (platform === 'darwin') token = darwinStart(pid, o);
  else if (platform === 'win32') token = win32Start(pid, o);
  if (real && pid === process.pid && token !== null) ownStart = token;
  return token;
}
let ownStart;

/** kill(pid, 0): EPERM means it exists (another user's); ESRCH means gone. Anything else is treated as alive. */
function isProcessAlive(pid, o) {
  if (!pidOk(pid)) return false;
  try { ((o && o.kill) || process.kill)(pid, 0); return true; } catch (error) { return !(error && error.code === 'ESRCH'); }
}

/**
 * Is the process that recorded (pid, processStart) still running?
 *   { alive: false, reason: 'dead' }            no such pid
 *   { alive: false, reason: 'pid-reused' }      the pid exists but its start token differs (a different process)
 *   { alive: true,  reason: 'same-process' }    pid + token match
 *   { alive: true,  reason: 'no-start-recorded' | 'start-unknown' }  cannot tell: treated as alive (never stale by guess)
 */
function holderStatus(pid, processStart, o) {
  if (!isProcessAlive(pid, o)) return { alive: false, reason: 'dead' };
  if (!processStart) return { alive: true, reason: 'no-start-recorded' };
  const now = getProcessStart(pid, o);
  if (now === null) return { alive: true, reason: 'start-unknown' };
  return now === processStart ? { alive: true, reason: 'same-process' } : { alive: false, reason: 'pid-reused' };
}

const isSameProcessAlive = (pid, processStart, o) => holderStatus(pid, processStart, o).alive;

module.exports = { getProcessStart, isProcessAlive, holderStatus, isSameProcessAlive, FILETIME_TO_TICKS, DEFAULT_PROBE_TIMEOUT_MS, HOOK_PROBE_TIMEOUT_MS, probeTimeout, defaultExec, makeDefaultExec };
