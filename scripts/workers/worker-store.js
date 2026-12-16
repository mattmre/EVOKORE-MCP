'use strict';

/**
 * Shared worker output storage helpers.
 *
 * Worker outputs live in `~/.evokore/workers/{sessionId}/{workerId}.json`.
 * Each file is a single JSON document of the form:
 *   {
 *     workerId: string,
 *     workerScript: string,         // e.g. "test_run"
 *     status: 'pending'|'running'|'complete'|'error',
 *     startedAt: ISO8601,
 *     completedAt?: ISO8601,
 *     result?: any,
 *     error?: string
 *   }
 *
 * Module is intentionally side-effect free at load time so worker child
 * scripts can require it without paying any setup cost beyond fs/path.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { sanitizeId, assertPublicWorkerIdentifiers, assertPublicWorkerRecord, assertFactoryWorkerIdentifiers } = require('./worker-boundaries');

function resolveEvokoreHome() {
  const o = process.env.EVOKORE_HOME;
  if (o && String(o).trim()) return path.resolve(String(o).trim());
  return path.join(os.homedir(), '.evokore');
}
function workersRoot() {
  return path.join(resolveEvokoreHome(), 'workers');
}
// Back-compat export name (resolved at require time; prefer workersRoot() for EVOKORE_HOME)
const WORKERS_ROOT = workersRoot();

function rawWorkersDirFor(sessionId) { return path.join(workersRoot(), sanitizeId(sessionId)); }
function rawWorkerPathFor(sessionId, workerId) { return path.join(rawWorkersDirFor(sessionId), `${sanitizeId(workerId)}.json`); }
function workersDirFor(sessionId) { assertPublicWorkerIdentifiers(sessionId); return rawWorkersDirFor(sessionId); }
function workerPathFor(sessionId, workerId) { assertPublicWorkerIdentifiers(sessionId, workerId); return rawWorkerPathFor(sessionId, workerId); }
function factoryWorkersDirFor(sessionId) { assertFactoryWorkerIdentifiers(sessionId); return rawWorkersDirFor(sessionId); }
function factoryWorkerPathFor(sessionId, workerId) { assertFactoryWorkerIdentifiers(sessionId, workerId); return rawWorkerPathFor(sessionId, workerId); }
function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function newWorkerId(workerScript) {
  const hex = crypto.randomBytes(6).toString('hex');
  const safeScript = sanitizeId(workerScript);
  return `${safeScript}-${Date.now()}-${hex}`;
}

function writeState(file, state) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(state, null, 2));
}
function readState(file) {
  if (!fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}
function writeWorkerState(sessionId, workerId, state) {
  const file = workerPathFor(sessionId, workerId);
  assertPublicWorkerRecord(state);
  writeState(file, state);
}
function readWorkerState(sessionId, workerId) {
  const state = readState(workerPathFor(sessionId, workerId));
  assertPublicWorkerRecord(state);
  return state;
}
function listWorkerStates(sessionId) {
  const dir = workersDirFor(sessionId);
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith('.json')) continue;
    assertPublicWorkerIdentifiers(sessionId, file.slice(0, -5));
    const state = readState(path.join(dir, file));
    assertPublicWorkerRecord(state);
    if (state) out.push(state);
  }
  return out;
}
// Trusted native factory callers select these explicitly after authorization;
// public helpers never fall back to them for a reserved name or record.
function writeFactoryWorkerState(sessionId, workerId, state) { writeState(factoryWorkerPathFor(sessionId, workerId), state); }
function readFactoryWorkerState(sessionId, workerId) { return readState(factoryWorkerPathFor(sessionId, workerId)); }
module.exports = {
  WORKERS_ROOT,
  workersDirFor,
  workerPathFor,
  ensureDir,
  newWorkerId,
  writeWorkerState,
  readWorkerState,
  listWorkerStates,
  sanitizeId,
  factoryWorkersDirFor, factoryWorkerPathFor, writeFactoryWorkerState, readFactoryWorkerState,
};
