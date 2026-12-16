'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { findExecutable, envValue } = require('../lib/portable-spawn');
const { assessChildResult } = require('./omp-child-result');
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
// Empty print input cannot fall through to a parent prompt if the extension fails to load.
const COMMAND_INPUT = '';
// Error messages and native stderr can contain private task/configuration text.
// Publish only known OS codes with fixed recovery guidance in the compact receipt.
const OS_ERROR_CODES = new Set(['ENOENT', 'EACCES', 'EPERM', 'ETIMEDOUT', 'EAGAIN', 'ENOMEM', 'ENFILE', 'EMFILE']);
const RECOVERY_HINTS = {
  'native-parent-launch': 'Check the OMP executable installation and PATH, then retry.',
  'private-directory-security': 'Check private temporary-directory permissions and Windows PowerShell availability, then retry.',
};
function safeOsErrorCode(error) {
  const code = error?.code;
  return typeof code === 'string' && OS_ERROR_CODES.has(code) ? code : null;
}
function failureDiagnostic(stage, error) {
  return { stage, errorCode: safeOsErrorCode(error), recoveryHint: RECOVERY_HINTS[stage] };
}

// Resolve only at execution: pure launch plans remain usable without installed CLIs.
function resolveLaunchCommand(command, { env = process.env, platform = process.platform } = {}) {
  const win = platform === 'win32', P = win ? path.win32 : path.posix;
  // A Windows root-relative path still depends on the current drive.
  const absolute = value => P.isAbsolute(value) && (!win || P.parse(value).root.length > 1);
  const native = value => !win || /\.(exe|com)$/i.test(value);
  if (!nonempty(command) || command.includes('\0')) throw new Error('Invalid routing executable');
  if (absolute(command)) {
    if (!native(command)) throw new Error('Windows routing requires a native .exe or .com executable; script shims are unsupported');
    return command;
  }
  if (win ? /[\\/:]/.test(command) : command.includes('/')) {
    throw new Error('Routing executable must be a bare PATH name or an explicit absolute path');
  }
  const delimiter = win ? ';' : ':';
  const directories = String(envValue(env, 'PATH', platform) || '').split(delimiter)
    .map(directory => win ? directory.trim().replace(/^"(.*)"$/, '$1') : directory)
    .filter(absolute);
  const executable = findExecutable(command, {
    PATH: directories.join(delimiter), PATHEXT: envValue(env, 'PATHEXT', platform),
  }, { platform, direct: true });
  if (!executable || !absolute(executable) || !native(executable)) {
    throw Object.assign(new Error('Routing executable not found on absolute PATH'), { code: 'ENOENT' });
  }
  return executable;
}

/** Pure launch description: does not write files or select a concrete model. */
function childLaunchPlan(control, options = {}) {
  if (!isRecord(control) || control.harness !== 'omp') throw new Error('Native OMP child control is required');
  if (control.selection?.effort !== undefined && control.selection.effort !== null) throw new Error('Separate OMP effort is unsupported; use a complete native model selector such as @memory:low');
  const command = options.binary === undefined ? 'omp' : options.binary;
  if (!nonempty(command) || command.includes('\0')) throw new Error('Invalid native OMP binary');
  const args = [];
  if (control.nativeProfile !== undefined && control.nativeProfile !== null) {
    if (typeof control.nativeProfile !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(control.nativeProfile)) throw new Error('Invalid native OMP profile');
    args.push('--profile', control.nativeProfile);
  }
  args.push('--print', '--mode', 'json', '--no-session', '--extension', path.resolve(__dirname, 'omp-child-extension.ts'));
  return { command, args, input: COMMAND_INPUT };
}


// Why this still uses PowerShell instead of scripts/lib/private-file.js (icacls by SID) -- a recorded decision, not an oversight:
//  1. It enforces more than the helper does: the directory must be EMPTY before it is protected, and the read-back compares
//     FileSystemRights, InheritanceFlags and PropagationFlags exactly for every rule through the .NET ACL object model.
//     The helper verifies the same trust set (current user, SYSTEM, Administrators) but not the empty-before-protect rule.
//  2. omp-child-launch.test.ts and omp-child-diagnostics.test.ts pin this exact argv/env contract, and the failure
//     diagnostic ('private-directory-security' -> "Windows PowerShell availability") is part of the receipt text.
//  3. The invocation is already safe: absolute System32 path built from an absolute SystemRoot, shell:false, no
//     interpolation (the target travels in an environment variable), -NoProfile, bounded timeout and output.
// Revisit by moving the empty-directory check into the helper first, then switching this function and those two tests together.
// Fixed script: the only target path is supplied through an environment variable.
const PRIVATE_DIRECTORY_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1') -ErrorAction Stop
$directory = [IO.Path]::GetFullPath($env:EVOKORE_OMP_PRIVATE_DIR)
$item = Get-Item -LiteralPath $directory -Force
if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Expected an owned regular directory' }
if (@(Get-ChildItem -LiteralPath $directory -Force).Count -ne 0) { throw 'Private directory must be empty before protection' }
$currentSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$expectedSids = @(@($currentSid, 'S-1-5-18', 'S-1-5-32-544') | Sort-Object -Unique)
$inheritance = [Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit'
$propagation = [Security.AccessControl.PropagationFlags]::None
$allow = [Security.AccessControl.AccessControlType]::Allow
$rights = [Security.AccessControl.FileSystemRights]::FullControl
$acl = New-Object Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true, $false)
foreach ($sidValue in $expectedSids) {
  $sid = New-Object Security.Principal.SecurityIdentifier($sidValue)
  $rule = New-Object Security.AccessControl.FileSystemAccessRule($sid, $rights, $inheritance, $propagation, $allow)
  [void]$acl.AddAccessRule($rule)
}
Set-Acl -LiteralPath $directory -AclObject $acl
$readback = Get-Acl -LiteralPath $directory
$rules = @($readback.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
$actualSids = @($rules | ForEach-Object { $_.IdentityReference.Value } | Sort-Object -Unique)
if (-not $readback.AreAccessRulesProtected -or $rules.Count -ne $expectedSids.Count -or ($actualSids -join ',') -ne ($expectedSids -join ',')) { throw 'Private directory DACL identity/protection verification failed' }
foreach ($rule in $rules) {
  if ($rule.IsInherited -or $rule.AccessControlType -ne $allow -or $rule.FileSystemRights -ne $rights -or $rule.InheritanceFlags -ne $inheritance -or $rule.PropagationFlags -ne $propagation) { throw 'Private directory DACL rights/inheritance verification failed' }
}
@{ verified = $true; currentSid = $currentSid; sids = $actualSids } | ConvertTo-Json -Compress
`;

function secureOwnedDirectory(directory, options = {}) {
  const platform = options.platform || process.platform;
  if (platform !== 'win32') { fs.chmodSync(directory, 0o700); return; }
  const systemRoot = options.systemRoot || process.env.SystemRoot || process.env.SYSTEMROOT;
  if (!nonempty(systemRoot) || !path.win32.isAbsolute(systemRoot)) throw new Error('Windows SystemRoot is unavailable');
  const command = path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = (options.spawnSync || spawnSync)(command, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', PRIVATE_DIRECTORY_SCRIPT], {
    env: { ...process.env, EVOKORE_OMP_PRIVATE_DIR: directory }, shell: false, windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 30000, maxBuffer: 65536,
  });
  if (result?.error || result?.status !== 0 || result?.signal !== null) {
    const error = new Error('Private directory DACL setup/readback failed: ' + (result?.stderr || result?.error?.message || 'PowerShell failed'));
    error.code = safeOsErrorCode(result?.error);
    throw error;
  }
  let readback;
  try { readback = JSON.parse(result.stdout); } catch { throw new Error('Private directory DACL readback is malformed'); }
  if (readback?.verified !== true) throw new Error('Private directory DACL readback was not verified');
}

function validSettledCleanup(cleanup, jobId) {
  if (!isRecord(cleanup) || cleanup.status !== 'settled' || !nonempty(cleanup.ownerId)) return false;
  for (const key of ['jobIds', 'cancelledJobIds']) {
    if (!Array.isArray(cleanup[key]) || !cleanup[key].every(nonempty) || new Set(cleanup[key]).size !== cleanup[key].length) return false;
  }
  return cleanup.jobIds.includes(jobId) && cleanup.cancelledJobIds.every(id => cleanup.jobIds.includes(id));
}

/**
 * Invoke the one-shot native session-start extension and assess its bound result. Native settings,
 * credentials, rules, extensions and permissions stay with OMP. Only request/receipt
 * and stdout logs are created in a fresh private task directory; none are deleted.
 */
function launchChild(control, prompt, options = {}) {
  let receiptPath, logPath, nativeExitCode = null, nativeSignal = null;
  const result = (status, reason, fields = {}) => ({
    status, reason, executionCompleted: false, validation: { status: 'caller-required' },
    ...fields, receiptPath, logPath, nativeExitCode, nativeSignal,
  });
  let plan;
  try {
    plan = childLaunchPlan(control, options);
    if (typeof prompt !== 'string' || Buffer.byteLength(prompt, 'utf8') > 12000) return result('invalid', 'invalid-native-child-prompt');
    // Validate serialization before creating artifacts; task text is never put in argv.
    JSON.stringify(control);
  } catch (error) { return result('invalid', 'invalid-native-child-request', { error: error.message }); }

  const requestId = randomUUID(), toolCallId = 'evokore-' + requestId;
  let logFd;
  try {
    const directory = fs.mkdtempSync(path.join(options.tmpRoot || os.tmpdir(), 'evokore-omp-child-'));
    try { (options.secureDirectory || secureOwnedDirectory)(directory); }
    catch (error) {
      return result('failed', 'private-directory-security-failed', {
        error: error.message, diagnostic: failureDiagnostic('private-directory-security', error),
      });
    }
    const requestPath = path.join(directory, 'request.json');
    receiptPath = path.join(directory, 'result.json');
    logPath = path.join(directory, 'stdout.log');
    const payload = { version: 1, requestId, toolCallId, control, prompt, receiptPath };
    fs.writeFileSync(requestPath, JSON.stringify(payload), { flag: 'wx', mode: 0o600 });
    logFd = fs.openSync(logPath, 'wx', 0o600);
    const invoke = options.spawnSync || spawnSync;
    let command;
    try { command = resolveLaunchCommand(plan.command); }
    catch (error) {
      return result('failed', 'native-parent-launch-error', {
        error: error.message, diagnostic: failureDiagnostic('native-parent-launch', error),
      });
    }
    const processResult = invoke(command, plan.args, {
      input: plan.input, stdio: ['pipe', logFd, 'inherit'], shell: false, windowsHide: true,
      env: { ...process.env, EVOKORE_OMP_CHILD_REQUEST: requestPath },
    });
    nativeExitCode = Number.isInteger(processResult?.status) ? processResult.status : null;
    nativeSignal = processResult?.signal ?? null;
    if (processResult?.error) {
      return result('failed', 'native-parent-launch-error', {
        error: processResult.error.message || String(processResult.error),
        diagnostic: failureDiagnostic('native-parent-launch', processResult.error),
      });
    }
    if (typeof processResult?.signal === 'string' && nonempty(processResult.signal)) return result('failed', 'native-parent-exit');
    if (!Number.isInteger(processResult?.status) || processResult?.signal !== null) return result('invalid', 'invalid-native-parent-result');
    if (processResult.status !== 0) return result('failed', 'native-parent-exit');

    let envelope;
    try {
      if (!fs.lstatSync(receiptPath).isFile()) return result('invalid', 'invalid-native-child-receipt-file');
      envelope = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    } catch (error) { return result('invalid', 'missing-or-malformed-native-child-receipt', { error: error.message }); }
    if (!isRecord(envelope) || envelope.version !== 1 || envelope.requestId !== requestId || envelope.toolCallId !== toolCallId || !nonempty(envelope.sessionId)) {
      return result('invalid', 'native-child-envelope-binding-mismatch');
    }
    if (envelope.error !== undefined) {
      if (!isRecord(envelope.error) || !nonempty(envelope.error.message)) return result('invalid', 'invalid-native-child-extension-error');
      return result('failed', 'native-child-extension-error', { error: envelope.error.message });
    }
    const assessment = assessChildResult(envelope.nativeToolResult, envelope.actualContext, { requestId, toolCallId, sessionId: envelope.sessionId });
    if (assessment.status === 'pending') {
      if (!validSettledCleanup(envelope.cleanup, assessment.jobId)) return result('invalid', 'invalid-native-async-cleanup');
      return { ...assessment, status: 'unsupported', reason: 'native-async-full-result-unavailable', executionCompleted: false, cleanup: envelope.cleanup, receiptPath, logPath, nativeExitCode, nativeSignal };
    }
    return { ...assessment, receiptPath, logPath, nativeExitCode, nativeSignal };
  } catch (error) { return result('failed', 'native-child-driver-error', { error: error.message }); }
  finally { if (logFd !== undefined) fs.closeSync(logFd); }
}

module.exports = { childLaunchPlan, launchChild, secureOwnedDirectory, resolveLaunchCommand };
