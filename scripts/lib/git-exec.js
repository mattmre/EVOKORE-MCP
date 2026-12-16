'use strict';

/**
 * Owned git for repo scripts (WP-I, S7-6/S7-7/S7-8/NEW-04). Same design on every OS.
 *
 * - `resolveGit(env, opts)`: git as an ABSOLUTE executable (in-process PATH walk over the ABSOLUTE PATH entries only, no shell,
 *   never the bare name). On win32 only a real `.exe` counts: a `git.cmd` shim cannot be spawned without a shell.
 * - `gitEnv(base, opts)`: the environment a script runs git in. Variables that redirect git to another repository, object
 *   store or template (a parent git process leaks these into hooks) are dropped, prompts are off, optional index locks are
 *   off (a read must not write), and user hooks / fsmonitor are neutralised through env-scoped config (git >= 2.31), so the
 *   argv of every call stays unchanged. `hooks: true` keeps core.hooksPath readable (setup-git-hooks inspects it).
 *   `isolate: true` is what every safety probe runs under (S7-7): no user or system config at all (GIT_CONFIG_GLOBAL is the
 *   null device, GIT_CONFIG_NOSYSTEM, core.excludesFile is the null device so the default XDG ignore file is dead too), so a
 *   `status.showUntrackedFiles=no`, a global excludes file, an `includeIf` or a `url.*.insteadOf` cannot change what a probe
 *   answers. The one thing carried over is `safe.directory` (as env-scoped config, which git honours as protected config),
 *   so a repository owned by another account still opens. Only `fetch` keeps the user's config: it needs credentials.
 */
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { findExecutable } = require('./portable-spawn');

// Variables that point git at some other repository / object store / template / helper set.
const REDIRECTING = new Set([
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE', 'GIT_PREFIX', 'GIT_TEMPLATE_DIR', 'GIT_EXEC_PATH',
]);

const cache = new Map();
/** @returns {string} absolute git executable; throws when git is not on PATH. opts: { platform, cwd, check } (check bypasses the cache).
 *  A relative PATH entry resolves against the cwd, so one could make a git planted in the working directory eligible and the
 *  answer would depend on where the caller stands (the cache would then pin whichever came first). Such entries are skipped,
 *  and the cache key is the filtered PATH. */
function resolveGit(env = process.env, opts = {}) { return resolveTool('git', env, opts); }
/** Same walk for any native tool (git, gh): absolute PATH entries only, a real `.exe` on win32. Throws `<name> executable not found on PATH`. */
function resolveTool(name, env = process.env, opts = {}) {
  const platform = opts.platform || process.platform;
  const win = platform === 'win32';
  const P = win ? path.win32 : path.posix;
  const pathKey = win ? Object.keys(env).find(k => /^path$/i.test(k) && env[k]) : (env.PATH ? 'PATH' : undefined);
  const unquote = dir => (win ? dir.trim().replace(/^"(.*)"$/, '$1') : dir);
  const absolute = String(pathKey ? env[pathKey] : '').split(win ? ';' : ':').filter(dir => dir && P.isAbsolute(unquote(dir))).join(win ? ';' : ':');
  const key = `${name}\0${platform}\0${absolute}`;
  if (!opts.check && cache.has(key)) return cache.get(key);
  const hits = findExecutable(name, pathKey ? { ...env, [pathKey]: absolute } : env, { all: true, platform, cwd: opts.cwd, check: opts.check })
    .filter(hit => P.isAbsolute(hit) && (!win || /\.exe$/i.test(hit)));
  if (!hits.length) throw new Error(`${name} executable not found on PATH`);
  if (!opts.check) cache.set(key, hits[0]);
  return hits[0];
}

// Programs git may exec for credentials / transport. A read-only probe has no business running them.
const HELPERS = new Set(['GIT_ASKPASS', 'SSH_ASKPASS', 'GIT_SSH', 'GIT_SSH_COMMAND']);

// The null device as git wants it spelled. Node's os.devNull on win32 is `\\.\nul`, which Git for Windows rejects as a config
// path ("unable to access"), while plain `NUL` works (mingw maps it); POSIX is /dev/null.
const nullDevice = platform => (platform === 'win32' ? 'NUL' : '/dev/null');

/** @returns {object} a fresh env object; `base` is never mutated. GIT_CONFIG_PARAMETERS (a parent `git -c ...`) is always
 *  dropped: it would re-inject config (core.hooksPath, core.fsmonitor) the env-scoped overrides below must own.
 *  `readOnly: true` also drops the credential/transport helpers (fetch is the only caller that needs them).
 *  `isolate: true` replaces the user/system config (see the header); `safeDirectory` (strings) is carried as safe.directory. */
function gitEnv(base = process.env, { hooks = false, isolate = false, readOnly = false, safeDirectory = [], platform = process.platform } = {}) {
  const win = platform === 'win32';
  const norm = k => (win ? k.toUpperCase() : k);
  const env = {};
  let count = 0;
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue;
    const name = norm(key);
    if (REDIRECTING.has(name) || name === 'GIT_CONFIG_PARAMETERS') continue;
    if (readOnly && HELPERS.has(name)) continue;
    if (name === 'GIT_CONFIG_COUNT') { count = Math.max(0, Number.parseInt(value, 10) || 0); continue; }
    if (isolate && (name === 'GIT_CONFIG_GLOBAL' || name === 'GIT_CONFIG_SYSTEM' || name === 'GIT_CONFIG_NOSYSTEM')) continue;
    // An isolated env also loses the caller's own GIT_CONFIG_KEY_n/VALUE_n pairs: they are user config by another name.
    if (isolate && /^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(name)) continue;
    env[key] = value;
  }
  if (isolate) count = 0;
  // Env-scoped config goes after any the caller already set, so ours wins only for the keys it names.
  const extra = [
    ['core.fsmonitor', 'false'],
    ...(hooks ? [] : [['core.hooksPath', os.devNull]]),
    ...(isolate ? [['core.excludesFile', nullDevice(platform)], ...safeDirectory.map(dir => ['safe.directory', dir])] : []),
  ];
  extra.forEach(([k, v], i) => { env[`GIT_CONFIG_KEY_${count + i}`] = k; env[`GIT_CONFIG_VALUE_${count + i}`] = v; });
  env.GIT_CONFIG_COUNT = String(count + extra.length);
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_OPTIONAL_LOCKS = '0';
  if (isolate) { env.GIT_CONFIG_GLOBAL = nullDevice(platform); env.GIT_CONFIG_NOSYSTEM = '1'; }
  return env;
}

const safeCache = new Map();
/** @returns {string[]} the safe.directory values of the user's global and system config (the only place git honours them),
 *  or [] when there are none or git cannot be asked. Asked once per distinct (PATH, HOME, config-file) tuple. A failure here
 *  only costs the carry-over: a repository git then considers unsafe fails its probe, which BLOCKS (never counts clean). */
function userSafeDirectories(base = process.env) {
  const pick = name => Object.keys(base).filter(k => k.toUpperCase() === name).map(k => base[k]).find(Boolean) || '';
  const key = ['PATH', 'HOME', 'USERPROFILE', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM', 'XDG_CONFIG_HOME'].map(pick).join('\0');
  if (safeCache.has(key)) return safeCache.get(key);
  const values = [];
  try {
    const exe = resolveGit(base);
    const env = gitEnv(base, { readOnly: true });
    for (const scope of ['--system', '--global']) {
      const run = spawnSync(exe, ['config', scope, '--get-all', 'safe.directory'], { env, encoding: 'utf8', timeout: 10000, windowsHide: true });
      if (!run.error && run.status === 0) values.push(...run.stdout.split(/\r?\n/).filter(Boolean));
    }
  } catch { /* no git: nothing to carry */ }
  safeCache.set(key, values);
  return values;
}

module.exports = { resolveGit, resolveTool, gitEnv, userSafeDirectories, nullDevice, REDIRECTING, HELPERS };
