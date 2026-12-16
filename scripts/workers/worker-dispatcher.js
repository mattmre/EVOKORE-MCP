'use strict';

const fs = require('fs');
const path = require('path');
const { fork } = require('child_process');
const { newWorkerId, writeWorkerState, readWorkerState, listWorkerStates, workerPathFor, workersDirFor, ensureDir,
  writeFactoryWorkerState, readFactoryWorkerState, factoryWorkerPathFor, factoryWorkersDirFor } = require('./worker-store');
const { assertPublicWorkerIdentifiers, assertPublicWorkerOptions, assertPublicWorkerRecord, assertFactoryWorkerIdentifiers } = require('./worker-boundaries');
const ALLOWED_WORKERS = new Set(['test_run', 'repo_analysis', 'security_scan', 'benchmark']);
function isAllowedWorkerType(workerType) { return ALLOWED_WORKERS.has(String(workerType)); }
function workerScriptPath(workerType) { return path.join(__dirname, `${workerType}.js`); }

function initial(sessionId, workerType, options, workerId, exclusive) {
  const state = { workerId, workerScript: workerType, status: 'pending', startedAt: new Date().toISOString(), options: options || {}, processExited: false };
  if (exclusive) {
    ensureDir(factoryWorkersDirFor(sessionId));
    const fd = fs.openSync(factoryWorkerPathFor(sessionId, workerId), 'wx', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(state)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  } else writeWorkerState(sessionId, workerId, state);
  return state;
}

// A success IPC is provisional. Only an observed zero exit may settle it.
function runWorker(sessionId, workerType, options, initialState, supervised) {
  const workerId = initialState.workerId;
  const { factoryAdmission, ...childOptions } = options || {};
  const env = { ...process.env, WORKER_ID: workerId, WORKER_SESSION_ID: String(sessionId || ''), WORKER_TYPE: workerType, WORKER_OPTIONS: JSON.stringify(childOptions) };
  delete env.EVOKORE_FACTORY_SUPERVISOR_JOB;
  const readState = supervised ? readFactoryWorkerState : readWorkerState;
  const writeState = supervised ? writeFactoryWorkerState : writeWorkerState;
  let child, completeReceived = false, failure = null;
  const write = fields => {
    const current = readState(sessionId, workerId) || initialState;
    writeState(sessionId, workerId, { ...current, ...fields });
  };
  try {
    child = fork(workerScriptPath(workerType), [], { env, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], detached: false, windowsHide: true,
      ...(supervised ? { cwd: options.cwd } : {}) });
    write({ pid: child.pid, supervisorPid: supervised ? process.pid : null, status: 'running' });
  } catch (err) {
    write({ status: 'error', completedAt: new Date().toISOString(), launchFailed: true,
      error: `fork_failed: ${err && err.message ? err.message : String(err)}` });
    return;
  }
  child.on('message', msg => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'start') write({ status: 'running' });
    else if (msg.type === 'complete') {
      // Reject contradictory repeated terminal messages, including pass-after-error.
      if (completeReceived) failure = failure || 'Worker sent duplicate completion IPC';
      completeReceived = true;
      const result = msg.result == null ? null : msg.result;
      if (result && typeof result === 'object' && (result.timedOut === true || Boolean(result.signal) || (typeof result.exitCode === 'number' && result.exitCode !== 0)))
        failure = failure || 'Worker reported an unsuccessful result through the complete IPC path';
      write({ status: 'running', completionReceived: true, result, ...(failure ? { error: failure } : {}) });
    } else if (msg.type === 'error') {
      failure = typeof msg.error === 'string' ? msg.error : JSON.stringify(msg.error);
      write({ status: 'running', error: failure, ...(msg.result !== undefined ? { result: msg.result } : {}) });
    }
  });
  child.on('error', err => {
    failure = failure || `child_error: ${err && err.message ? err.message : String(err)}`;
    write({ status: 'error', error: failure, completedAt: new Date().toISOString(), launchFailed: !child.pid });
  });
  child.on('exit', (code, signal) => {
    // Always retain the actual exit, even after an earlier complete/error message.
    const badExit = code !== 0 || Boolean(signal);
    if (badExit) failure = failure || (signal ? `exit_signal_${signal}` : `exit_code_${code}`);
    if (!completeReceived && !failure) failure = 'Worker exited without completion IPC';
    write({ status: failure ? 'error' : 'complete', completedAt: new Date().toISOString(), processExited: true,
      exitCode: Number.isInteger(code) ? code : null, exitSignal: signal || null, completionReceived: completeReceived,
      ...(failure ? { error: failure } : {}) });
  });
  if (!supervised) { try { child.unref(); } catch { /* already exited */ } }
}

function dispatchWorker(sessionId, workerType, options = {}) {
  assertPublicWorkerIdentifiers(sessionId);
  assertPublicWorkerOptions(options);
  if (!isAllowedWorkerType(workerType)) throw new Error(`Unknown worker type: ${workerType}`);
  const workerId = newWorkerId(workerType);
  runWorker(sessionId, workerType, options, initial(sessionId, workerType, options, workerId, false), false);
  return { workerId };
}

// Internal native factory entry point. The claim ID is persisted by the factory
// before this call; an exclusive worker record makes a second launch impossible.
function dispatchFactoryWorker(sessionId, workerType, options, workerId) {
  assertFactoryWorkerIdentifiers(sessionId, workerId);
  if ((!isAllowedWorkerType(workerType) && workerType !== 'factory_role') || !/^factory-[0-9a-f-]{36}$/.test(workerId)) throw new Error('Invalid factory worker claim');
  const state = initial(sessionId, workerType, options, workerId, true);
  try {
    const supervisor = fork(__filename, [], { detached: true, windowsHide: true, stdio: 'ignore',
      env: { ...process.env, EVOKORE_FACTORY_SUPERVISOR_JOB: JSON.stringify({ sessionId, workerId }) } });
    supervisor.on('error', error => writeFactoryWorkerState(sessionId, workerId, { ...state, status: 'error', launchFailed: true, error: `supervisor_launch_failed: ${error.code || 'UNKNOWN'}` }));
    supervisor.unref();
  } catch (error) {
    writeFactoryWorkerState(sessionId, workerId, { ...state, status: 'error', launchFailed: true, error: `supervisor_launch_failed: ${error.code || 'UNKNOWN'}` });
  }
  return { workerId };
}
function getMostRecentWorker(sessionId, workerType) {
  assertPublicWorkerIdentifiers(sessionId);
  assertPublicWorkerRecord({ workerScript: workerType });
  const all = listWorkerStates(sessionId).filter(w => w.workerScript === workerType);
  all.sort((a,b) => String(b.startedAt).localeCompare(String(a.startedAt)));
  return all[0] || null;
}
function getCompletedWorkerResults(sessionId) {
  assertPublicWorkerIdentifiers(sessionId);
  return listWorkerStates(sessionId).filter(w => (w.status === 'complete' || w.status === 'error') && w.processExited === true)
    .sort((a,b) => String(b.completedAt || b.startedAt).localeCompare(String(a.completedAt || a.startedAt)));
}
module.exports = { ALLOWED_WORKERS, isAllowedWorkerType, workerScriptPath, dispatchWorker, dispatchFactoryWorker,
  getMostRecentWorker, getCompletedWorkerResults, workerPathFor, workersDirFor };
if (require.main === module) {
  try {
    const job = JSON.parse(process.env.EVOKORE_FACTORY_SUPERVISOR_JOB || 'null');
    if (!job || !/^factory-[0-9a-f-]{36}$/.test(job.workerId)) throw new Error('Invalid supervisor job');
    assertFactoryWorkerIdentifiers(job.sessionId, job.workerId);
    const state = readFactoryWorkerState(job.sessionId, job.workerId);
    if (!state || state.status !== 'pending' || state.processExited !== false || (!isAllowedWorkerType(state.workerScript) && state.workerScript !== 'factory_role')) throw new Error('Supervisor claim mismatch');
    try {
      const admission = state.options.factoryAdmission;
      if (!admission || require('crypto').createHash('sha256').update(fs.readFileSync(admission.configPath)).digest('hex') !== admission.configSha256) throw new Error('configuration changed');
      const { captureFiles } = require('../../dist/factory/capture.js');
      const live = captureFiles(state.options.cwd, admission.files.map(file => file.path), 4 * 1024 * 1024, [], 32 * 1024 * 1024);
      if (live.rootIdentity !== admission.workspaceIdentity || admission.files.some(expected => !live.files.some(actual => actual.path === expected.path && actual.sha256 === expected.sha256 && actual.identity === expected.identity && actual.stamp === expected.stamp))) throw new Error('source or workspace changed');
    } catch {
      writeFactoryWorkerState(job.sessionId, job.workerId, { ...state, status: 'error', launchFailed: true, error: 'supervisor_preflight_failed' });
      process.exitCode = 1; return;
    }
    runWorker(job.sessionId, state.workerScript, state.options, state, true);
  } catch { process.exitCode = 1; }
}
