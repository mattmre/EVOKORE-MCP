'use strict';

// Windows BHK uses the existing private IPC startup gate and native Job Object.
// Interpreter discovery is itself a contained payload: a hostile Python
// startup environment must not execute before isolation or survive owner death.
const path = require('path');
const { spawn } = require('child_process');

function runCollector(pythonArgs, { timeoutMs = 15000, maxOutput = 4 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    let job;
    try {
      const { createWindowsProcessJob } = require('../dist/WindowsProcessSandbox.js');
      job = createWindowsProcessJob();
    } catch (error) {
      reject(new Error('BHK Windows containment unavailable: ' + error.message));
      return;
    }
    let child, timer, assigned = false, failure, cleanupError, receipt;
    const stdout = [], stderr = [];
    let count = 0;
    const stop = error => {
      failure ||= error;
      try { job.terminateAndClose(); }
      catch (cleanup) { cleanupError ||= cleanup; }
      // Assignment can fail before this owned supervisor belongs to the job.
      if (!assigned && child) { try { child.kill('SIGKILL'); } catch { /* already exited */ } }
    };
    const interrupt = () => stop(new Error('BHK collection cancelled'));
    const cleanup = () => {
      clearTimeout(timer);
      process.removeListener('SIGINT', interrupt);
      process.removeListener('SIGTERM', interrupt);
    };
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', interrupt);
    try {
      child = spawn(process.execPath, [path.join(__dirname, '../dist/SandboxProcessSupervisor.js')], {
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, shell: false, windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      });
    } catch (error) {
      stop(error);
      cleanup();
      reject(cleanupError || failure);
      return;
    }
    timer = setTimeout(() => stop(new Error('BHK collector deadline exceeded')), Math.max(0, deadline - Date.now()));
    const capture = (chunks, bytes) => {
      count += bytes.length;
      if (count > maxOutput) stop(new Error('BHK collector output limit exceeded'));
      else chunks.push(bytes);
    };
    child.stdout.on('data', bytes => capture(stdout, bytes));
    child.stderr.on('data', bytes => capture(stderr, bytes));
    child.once('spawn', () => {
      if (failure || cleanupError) { stop(); return; }
      try {
        if (!child.pid) throw new Error('BHK Windows supervisor has no PID');
        job.assign(child.pid);
        assigned = true;
        child.send({ type: 'start', command: process.execPath, args: [__filename, ...pythonArgs] }, error => {
          if (error) stop(error);
        });
      } catch (error) { stop(error); }
    });
    child.on('message', message => {
      if (!message || message.type !== 'sandbox-exit' || !Number.isInteger(message.code)
          || !(message.signal === null || typeof message.signal === 'string') || receipt !== undefined) {
        stop(new Error('BHK Windows supervisor returned an invalid exit receipt'));
        return;
      }
      receipt = { status: message.code, signal: message.signal };
      clearTimeout(timer);
      // A completed collector can leave pipe-inheriting descendants behind.
      // Terminate them now, then drain already-written bytes before settling.
      stop();
    });
    child.once('error', error => stop(error));
    child.once('close', () => {
      cleanup();
      stop();
      if (cleanupError || failure) { reject(cleanupError || failure); return; }
      if (!receipt) { reject(new Error('BHK Windows supervisor exited without a payload receipt')); return; }
      resolve({ ...receipt, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) });
    });
  });
}

function startPython(pythonArgs, { resolve } = {}) {
  let executable;
  try {
    // Lazy: dist ships with the package (scripts/ resolvers do not), and a missing build is a clear failure.
    if (!resolve) resolve = require('../dist/hostInterpreters.js').resolvePythonInfo;
    // Shared resolver; isolation (-I -S -B) stays opt-in and BHK-only: it ignores PYTHON* and
    // user-site/current-directory injection and blocks sitecustomize/.pth hooks during discovery.
    const info = resolve({ requiredModules: [], isolated: true, realpath: true, timeout: 2000, platform: 'win32' });
    if (typeof info.executable !== 'string' || !path.win32.isAbsolute(info.executable)) throw new Error('invalid native interpreter path');
    executable = info.executable;
  } catch (error) {
    process.stderr.write('BHK Python unavailable: ' + error.message + '\n');
    process.exitCode = 127;
    return;
  }
  const python = spawn(executable, pythonArgs, { shell: false, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'] });
  python.once('error', error => {
    process.stderr.write('BHK Python unavailable: ' + error.code + '\n');
    process.exitCode = 127;
  });
  python.once('exit', code => { process.exitCode = Number.isInteger(code) ? code : 1; });
}

module.exports = { runCollector, startPython };
if (require.main === module) startPython(process.argv.slice(2));