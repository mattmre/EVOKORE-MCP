'use strict';

/**
 * Portable process helpers shared by repo scripts (W0-a, S8-18/S6-4).
 *
 * - `sync` / `spawn`: cross-spawn, so `.cmd`/`.bat` shims (hermes, omp, ...) launch on
 *   Windows without `shell: true`. cross-spawn is a declared direct dependency, loaded
 *   on first use so the resolvers also work where node_modules is absent.
 * - `findExecutable(cmd, env, {all})`: in-process PATH walk (PATHEXT on win32, X_OK on POSIX),
 *   no shell, no `where`/`which`. Mirrors src/utils/findExecutable.ts; the two are kept in
 *   step by tests/integration/find-executable.test.ts running one table against both.
 *   `all: true` returns every match in PATH order (used to step over the WSL/Store bash launchers).
 * - `commandExists(name)`: boolean wrapper.
 */
const fs = require('fs');
const path = require('path');

const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD';
const DIRECT_EXTS = ['.EXE', '.COM'];

function envValue(env, name, platform) {
  if (env[name] !== undefined) return env[name];
  if (platform !== 'win32') return undefined;
  const key = Object.keys(env).find(candidate => candidate.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : env[key];
}

function defaultCheck(candidate, platform) {
  try {
    if (!fs.statSync(candidate).isFile()) return false;
    if (platform !== 'win32') fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch { return false; }
}

/**
 * @returns {string|null|string[]} absolute path of the first match (null if none); with
 * opts.all, an array of every match.
 * opts: { platform, cwd, all, direct, check(candidate)->boolean } (check replaces the fs probe; for tests).
 * `direct: true` is for callers that hand the result to spawn WITHOUT a shell: on win32 only .exe/.com match
 * (no .cmd/.bat shims, no .js/.vbs/.py PATHEXT entries); POSIX is unchanged (X_OK is already direct).
 */
function findExecutable(cmd, env = process.env, opts = {}) {
  const platform = opts.platform || process.platform;
  const win = platform === 'win32';
  const P = win ? path.win32 : path.posix;
  const check = opts.check || (candidate => defaultCheck(candidate, platform));
  if (typeof cmd !== 'string' || !cmd.trim()) return opts.all ? [] : null;
  const name = win ? cmd.replace(/^"(.*)"$/, '$1') : cmd;
  let suffixes = [''];
  if (win) {
    const exts = String(envValue(env, 'PATHEXT', platform) || DEFAULT_PATHEXT).split(';').map(ext => ext.trim()).filter(Boolean);
    const own = P.extname(name).toUpperCase();
    if (opts.direct) {
      // Direct-spawn mode: only what CreateProcess runs without a shell (.exe/.com). A .cmd/.bat/.js/.vbs
      // match, even one PATHEXT lists, is not a candidate; an explicit .cmd/.bat name finds nothing.
      const direct = exts.filter(ext => DIRECT_EXTS.includes(ext.toUpperCase()));
      suffixes = DIRECT_EXTS.includes(own) ? [''] : exts.some(ext => ext.toUpperCase() === own) ? [] : direct.length ? direct : ['.EXE', '.COM'];
    } else {
      // A bare "npx" file is a sh shim CreateProcess cannot run; only PATHEXT forms count.
      suffixes = exts.some(ext => ext.toUpperCase() === own) ? [''] : exts;
    }
  }
  const hits = [];
  const probe = base => {
    for (const suffix of suffixes) {
      const candidate = P.resolve(opts.cwd || process.cwd(), base + suffix);
      if (check(candidate)) { hits.push(candidate); if (!opts.all) return candidate; }
    }
    return null;
  };
  // A name with a directory part is checked directly, never searched on PATH.
  if (win ? /[\\/]/.test(name) : name.includes('/')) { const found = probe(name); return opts.all ? hits : found; }
  const rawPath = envValue(env, 'PATH', platform);
  if (!rawPath) return opts.all ? hits : null;
  for (const raw of String(rawPath).split(win ? ';' : ':')) {
    const dir = win ? raw.trim().replace(/^"(.*)"$/, '$1') : raw;
    if (!dir) continue;
    const found = probe(P.join(dir, name));
    if (found && !opts.all) return found;
  }
  return opts.all ? hits : null;
}

function commandExists(name, env = process.env, opts = {}) {
  return findExecutable(name, env, { ...opts, all: false }) !== null;
}

const loadCrossSpawn = () => require('cross-spawn');
module.exports = {
  get sync() { return loadCrossSpawn().sync; },
  get spawn() { return loadCrossSpawn(); },
  get crossSpawn() { return loadCrossSpawn(); },
  findExecutable, commandExists, DEFAULT_PATHEXT, envValue,
};
