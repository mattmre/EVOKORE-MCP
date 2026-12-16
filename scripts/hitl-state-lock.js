#!/usr/bin/env node
'use strict';

/**
 * The single-host HITL state lock (`<EVOKORE_HOME>/.hitl-state.lock`) on the shared owned-lock module.
 * The owner record is diagnostics only ({pid, nonce, startedAt, operation, processStart}) and never carries an approval token.
 * A stale lock is NEVER taken over automatically (owner decision X2); the operator inspects and breaks it by hand:
 *
 *   node scripts/hitl-state-lock.js --inspect [--state-dir <dir>] [--json]
 *   node scripts/hitl-state-lock.js --break-lock <nonce> [--state-dir <dir>] [--force] [--json]
 *
 * <dir> defaults to $EVOKORE_HOME, then ~/.evokore. --break-lock refuses a running holder unless --force.
 */
const os = require('os');
const path = require('path');
const lock = require('./lib/owned-lock');

const LABEL = 'HITL state lock';

function lockPath(stateDir) {
  return path.join(path.resolve(stateDir), '.hitl-state.lock');
}

/** The exact manual-recovery command for `stateDir`, with `<nonce>` left for formatBusy to fill in. */
function breakCommand(stateDir) {
  return 'node "' + __filename + '" --break-lock <nonce> --state-dir "' + path.resolve(stateDir) + '"';
}

const tryAcquire = (stateDir, operation, options) => lock.tryAcquire(lockPath(stateDir), operation, options);
const acquireAsync = (stateDir, operation, options) => lock.acquireAsync(lockPath(stateDir), operation, options);
const withLockSync = (stateDir, operation, callback, options) => lock.withLockSync(lockPath(stateDir), operation, callback, { label: LABEL, ...options });
const withLockAsync = (stateDir, operation, callback, options) => lock.withLockAsync(lockPath(stateDir), operation, callback, { label: LABEL, ...options });
const describe = (stateDir, options) => lock.describe(lockPath(stateDir), options);
const breakLock = (stateDir, nonce, options) => lock.breakLock(lockPath(stateDir), nonce, options);
/** Busy-lock text: holder pid / liveness / start / nonce plus the manual break command. Never throws. */
const describeBusy = (stateDir, options) => lock.describeBusy(lockPath(stateDir), { label: LABEL, breakCommand: breakCommand(stateDir) }, options);

function defaultStateDir(env) {
  const e = env || process.env;
  return e.EVOKORE_HOME && String(e.EVOKORE_HOME).trim() ? path.resolve(String(e.EVOKORE_HOME).trim()) : path.join(os.homedir(), '.evokore');
}

function main(argv, io) {
  const flags = lock.parseLockFlags(argv);
  let stateDir = null;
  const rest = flags.rest;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--state-dir' && i + 1 < rest.length) stateDir = rest[++i];
    else flags.errors.push('Unknown or incomplete argument: ' + rest[i]);
  }
  const c = io || {};
  if (!flags.inspect && flags.breakNonce === null && !flags.errors.length) {
    flags.errors.push('Usage: hitl-state-lock.js --inspect | --break-lock <nonce> [--force] [--json] [--state-dir <dir>]');
  }
  const dir = stateDir || defaultStateDir(c.env);
  return lock.runLockCommand(flags, {
    lockFile: lockPath(dir), label: LABEL, breakCommand: breakCommand(dir), stdout: c.stdout, stderr: c.stderr, options: c.options,
  });
}

module.exports = {
  lockPath,
  breakCommand,
  tryAcquire,
  acquireAsync,
  withLockSync,
  withLockAsync,
  describe,
  describeBusy,
  breakLock,
  defaultStateDir,
  main,
};

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (error) {
    process.stderr.write('hitl-state-lock: ' + (error && error.message) + '\n');
    process.exitCode = 1;
  }
}
