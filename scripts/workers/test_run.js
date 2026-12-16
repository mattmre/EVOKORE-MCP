#!/usr/bin/env node
'use strict';

/**
 * test_run worker -- runs vitest (or a user-provided cmd) and captures
 * pass/fail counts and trimmed output.
 *
 * Spawn portability (S4-8/S8-1): nothing here goes through npx, npx.cmd, cmd.exe or a shell. The default
 * (no cmd, or cmd 'npx' running vitest) is process.execPath + the vitest entry resolved from the
 * project's cwd; 'npx' for anything else is node + npx-cli.js, 'npm' is node + npm-cli.js. Any other
 * caller-supplied cmd is resolved by findExecutable in direct mode to an absolute program and spawned
 * as-is, so its arguments arrive intact; a win32 .cmd/.bat is rejected with a clear error (see
 * resolveCallerCmd). Same design on Windows and POSIX. Every module this file loads must ship in
 * package.json "files" (tests/integration/worker-dispatch.test.ts walks the require graph).
 */

const { spawnSync } = require('child_process');
const path = require('path');

// Non-factory output is clipped to 8000/4000 chars afterwards, so a large buffer only has to
// outlast chatty test runs; the factory path parses the whole JSON report and keeps its tight cap.
const MAX_BUFFER = { factory: 2 * 1024 * 1024, run: 16 * 1024 * 1024 };

function send(msg) {
  if (typeof process.send === 'function') {
    try { process.send(msg); } catch { /* ignore IPC errors */ }
  }
}

function finish(msg, code) {
  process.exitCode = code;
  if (typeof process.send === 'function' && process.connected) {
    try { process.send(msg, () => { if (process.connected) process.disconnect(); }); }
    catch { if (process.connected) process.disconnect(); }
  }
}

function parseOptions() {
  try { return JSON.parse(process.env.WORKER_OPTIONS || '{}'); } catch { return {}; }
}

function clip(text, max) {
  if (!text) return '';
  return text.length > max ? text.slice(0, max) + `\n...[truncated ${text.length - max} chars]` : text;
}

function parseVitestSummary(output) {
  const out = String(output || '');
  // Vitest "Tests" line (varies in newer versions); accept e.g. "Tests  10 passed (10)" or "Test Files  3 passed | 1 failed (4)"
  const passedMatch = out.match(/Tests\s+([\d]+)\s+passed/i);
  const failedMatch = out.match(/([\d]+)\s+failed/i);
  return {
    passed: passedMatch ? parseInt(passedMatch[1], 10) : null,
    failed: failedMatch ? parseInt(failedMatch[1], 10) : 0,
  };
}

/**
 * Absolute vitest bin script (vitest.mjs) resolved from the project (cwd) first, then from this checkout; null if
 * neither has it. vitest's `exports` map does not expose vitest.mjs, so resolve package.json (always exported)
 * and take the `bin` entry beside it.
 */
function resolveVitestEntry(cwd) {
  const fs = require('fs');
  for (const base of [cwd, __dirname]) {
    try {
      const pkgPath = require.resolve('vitest/package.json', { paths: [base] });
      const bin = JSON.parse(fs.readFileSync(pkgPath, 'utf8')).bin;
      const rel = typeof bin === 'string' ? bin : (bin && bin.vitest) || 'vitest.mjs';
      const entry = path.resolve(path.dirname(pkgPath), rel);
      if (fs.existsSync(entry)) return entry;
    } catch { /* try the next base */ }
  }
  return null;
}

const DEFAULT_VITEST_ARGS = ['vitest', 'run', '--reporter=default'];

const WIN_SHIM = /\.(?:cmd|bat)$/i;

/**
 * A caller-supplied cmd, resolved to an absolute program that spawns WITHOUT a shell: findExecutable in direct mode
 * (win32: .exe/.com only; POSIX: an X_OK file). A win32 .cmd/.bat is rejected, not run: cmd.exe would re-parse the
 * argument line (a `^` or `%` in an argument is rewritten), so the arguments would not arrive intact. Pass node + the
 * script, or an .exe. deps.find(name, opts) / deps.platform are for tests.
 */
function resolveCallerCmd(cmd, cwd, deps = {}) {
  const platform = deps.platform || process.platform;
  const find = deps.find || ((name, o) => require('../lib/portable-spawn').findExecutable(name, process.env, o));
  const shim = `cmd '${cmd}' is a .cmd/.bat shim: Windows runs those through cmd.exe, which re-parses arguments (^ and % are rewritten). Pass node plus the script, or an .exe.`;
  const win = platform === 'win32';
  if (win && WIN_SHIM.test(String(cmd).trim().replace(/^"(.*)"$/, '$1'))) return { error: shim };
  const found = find(cmd, { platform, cwd, direct: true });
  if (found) return { cmd: found };
  if (win) { const any = find(cmd, { platform, cwd }); if (any && WIN_SHIM.test(any)) return { error: shim }; }
  return { error: `cmd '${cmd}' was not found as ${win ? 'an .exe/.com' : 'an executable file'} (absolute path or on PATH).` };
}

/**
 * Pure planner: { cmd, args, via: 'node' | 'direct' } or { error }.
 * deps: resolveVitest(cwd), resolveNpxCli(), resolveNpmCli(), find, platform, for tests.
 */
function planInvocation({ factory, opts, cwd, deps = {} }) {
  if (factory) return { cmd: process.execPath, args: [path.join(__dirname, 'factory-vitest-runner.js')], via: 'node' };
  const userArgs = Array.isArray(opts.args) && opts.args.length > 0 ? opts.args : null;
  if (opts.cmd === 'npm') {
    // Never npm / npm.cmd: node + npm-cli.js, like npx below.
    if (!userArgs) return { error: "cmd 'npm' needs explicit args (for example [\"test\"])." };
    try { return { cmd: process.execPath, args: [(deps.resolveNpmCli || (() => require('../local-ci-tools').resolveNpmCli(process.env)))(), ...userArgs], via: 'node' }; }
    catch (err) { return { error: err && err.message ? err.message : String(err) }; }
  }
  if (opts.cmd && opts.cmd !== 'npx') {
    const resolved = resolveCallerCmd(opts.cmd, cwd, deps);
    // neverRan: the caller's command could not be launched at all, the same terminal shape as a failed spawn.
    return resolved.error ? { ...resolved, neverRan: true } : { cmd: resolved.cmd, args: userArgs || DEFAULT_VITEST_ARGS, via: 'direct' };
  }
  // cmd omitted or 'npx': vitest runs as node + vitest.mjs, anything else as node + npx-cli.js.
  const vitestArgs = userArgs ? (userArgs[0] === 'vitest' ? userArgs.slice(1) : null) : DEFAULT_VITEST_ARGS.slice(1);
  if (vitestArgs) {
    const entry = (deps.resolveVitest || resolveVitestEntry)(cwd);
    if (!entry) return { error: `vitest is not installed for ${cwd}: cannot resolve vitest/vitest.mjs. Install it in the project or pass an explicit cmd.` };
    return { cmd: process.execPath, args: [entry, ...vitestArgs], via: 'node' };
  }
  try {
    const npxCli = (deps.resolveNpxCli || (() => require('../local-ci-tools').resolveNpxCli(process.env)))();
    return { cmd: process.execPath, args: [npxCli, ...userArgs], via: 'node' };
  } catch (err) {
    return { error: err && err.message ? err.message : String(err) };
  }
}

/** The failure reason for a result that is not a clean success; ENOBUFS is tested first (it also sets a signal). */
function failureReason(r, { timedOut, timeoutMs, maxBuffer, reportValid }) {
  if (r.error && r.error.code === 'ENOBUFS') return `worker output exceeded ${maxBuffer} bytes`;
  if (timedOut) return `worker timed out after ${timeoutMs}ms`;
  if (r.signal) return `worker terminated by signal ${r.signal}`;
  if (r.error) return `worker spawn failed: ${r.error.message || r.error.code || String(r.error)}`;
  return !reportValid ? 'Exact configured tests lack complete passing assertion coverage' : `worker exited with code ${r.status}`;
}

function main() {
  send({ type: 'start', workerId: process.env.WORKER_ID });

  const opts = parseOptions();
  const cwd = opts.cwd || process.cwd();
  const factory = opts.factoryExact === true;
  if (factory && (!Array.isArray(opts.testFiles) || !opts.testFiles.length || opts.testFiles.some(file => typeof file !== 'string' || !file || file.startsWith('-') || /[\0\r\n]/.test(file)))) {
    finish({ type: 'error', error: 'Factory test_run requires exact configured test files' }, 1); return;
  }
  const plan = planInvocation({ factory, opts, cwd });
  if (plan.neverRan) {
    // Same contract as a spawn failure: a terminal error whose result has exitCode null and no signal.
    finish({ type: 'error', error: `worker spawn failed: ${plan.error}`,
      result: { cwd, cmd: `${opts.cmd} ${(Array.isArray(opts.args) ? opts.args : []).join(' ')}`, exitCode: null, signal: null, timedOut: false, passed: 0, failed: 0, output: '', stderr: '', outputComplete: true } }, 1);
    return;
  }
  if (plan.error) { finish({ type: 'error', error: plan.error }, 1); return; }
  const { cmd, args } = plan;
  const timeoutMs = Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : 120_000;
  const maxBuffer = factory ? MAX_BUFFER.factory : MAX_BUFFER.run;

  let result;
  try {
    const r = spawnSync(cmd, args, { cwd, timeout: timeoutMs, encoding: 'utf8', shell: false, windowsHide: true, maxBuffer });
    const stdout = factory ? (r.stdout || '') : clip(r.stdout || '', 8000);
    const stderr = factory ? (r.stderr || '') : clip(r.stderr || '', 4000);
    const summary = parseVitestSummary((r.stdout || '') + '\n' + (r.stderr || ''));
    let testFiles = [], reportValid = !factory;
    if (factory) {
      try {
        const report = JSON.parse(r.stdout || '');
        ({ testFiles, reportValid } = require('./factory-vitest-runner').assessExactReport(report, cwd, opts.testFiles));
      } catch { reportValid = false; }
    }
    const timedOut = Boolean(r.error && r.error.code === 'ETIMEDOUT');
    // No process ran (ENOENT, EACCES...): exitCode is null on every OS, never an exit code of anything.
    const neverRan = Boolean(r.error && r.error.code !== 'ETIMEDOUT' && r.error.code !== 'ENOBUFS');
    result = {
      cwd,
      cmd: `${cmd} ${args.join(' ')}`,
      exitCode: neverRan ? null : r.status,
      signal: r.signal || null,
      timedOut,
      passed: summary.passed,
      failed: summary.failed,
      output: stdout,
      stderr,
      outputComplete: !r.error || r.error.code !== 'ENOBUFS',
      ...(factory ? { testFiles, reportValid, requestedTestFiles: opts.testFiles } : {}),
    };

    // A timeout, signal, non-zero exit, or spawn error is a failed terminal
    // state. Never report one of these outcomes through the success IPC path.
    if (timedOut || r.signal || r.status !== 0 || r.error || !reportValid) {
      finish({ type: 'error', error: failureReason(r, { timedOut, timeoutMs, maxBuffer, reportValid }), result }, 1);
      return;
    }
  } catch (err) {
    finish({ type: 'error', error: err && err.message ? err.message : String(err) }, 1);
    return;
  }

  finish({ type: 'complete', result }, 0);
}

if (require.main === module) main();
module.exports = { planInvocation, resolveCallerCmd, resolveVitestEntry, failureReason, MAX_BUFFER };
