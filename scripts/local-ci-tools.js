'use strict';

/**
 * Verified tool resolvers shared by the gate, the Python-backed scripts and their tests
 * (W0-a: S1-2, S9-01, M-03, S4-5, S8-18).
 *
 * Every resolver returns an ABSOLUTE path it has actually run. Nothing here spawns npm, npx,
 * python, bash or a container CLI by bare name and nothing uses shell:true. A bare name is
 * first turned into an absolute path by an in-process PATH walk (scripts/lib/portable-spawn.js).
 * Every resolver takes injected `spawn`, `find`, `platform` and `env` so the win32 logic runs
 * under test on Linux and the POSIX logic runs under test on Windows.
 *
 * node + npm-cli.js stands in for npm/npx (no .cmd shims, no shell).
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DEV_MODULES = ['pytest', 'jsonschema', 'yaml'];
const MODULE_NAME = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
// Normalised with backslashes + lower case before matching.
const WIN_BASH_LAUNCHER = /\\windows\\(?:system32|sysnative|syswow64)\\|\\windowsapps\\/;
const WIN_PYTHON_STUB = /\\microsoft\\windowsapps\\/;
const winKey = value => String(value).replace(/\//g, '\\').toLowerCase();

// Every resolver here hands its result to spawn without a shell, so the PATH walk is direct-spawn
// mode: on win32 only .exe/.com match (never a .cmd/.bat shim or a .js/.vbs/.py PATHEXT entry).
const lazyFind = (name, env, platform, opts = {}) => require('./lib/portable-spawn').findExecutable(name, env, { platform, direct: true, ...opts });
const isAbsoluteFor = (platform, value) => (platform === 'win32' ? path.win32 : path.posix).isAbsolute(value);
const envGet = (env, name) => {
  if (env[name] !== undefined) return env[name];
  const key = Object.keys(env).find(candidate => candidate.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : env[key];
};
/** Lower-case `<SystemRoot|windir>\<system32|sysnative|syswow64>\` prefixes (SystemRoot need not be C:\Windows). */
function windowsLauncherDirs(env = {}) {
  const dirs = [];
  for (const name of ['SystemRoot', 'windir']) {
    const root = envGet(env, name);
    if (typeof root !== 'string' || !root.trim()) continue;
    const base = winKey(root.trim().replace(/^"(.*)"$/, '$1')).replace(/\\+$/, '');
    for (const sub of ['system32', 'sysnative', 'syswow64']) { const dir = `${base}\\${sub}\\`; if (!dirs.includes(dir)) dirs.push(dir); }
  }
  return dirs;
}
/** True for the WSL/Store launcher locations: the hard-coded `\windows\system32` forms, anything under SystemRoot/windir, and WindowsApps. */
function isWindowsLauncher(platform, value, env = {}) {
  if (platform !== 'win32') return false;
  const key = winKey(value);
  return WIN_BASH_LAUNCHER.test(key) || windowsLauncherDirs(env).some(dir => key.startsWith(dir));
}
// Where a git.exe sits below the Git for Windows root (longest first), and what marks a directory as that root.
const GIT_LAYOUTS = [['mingw64', 'bin'], ['ucrt64', 'bin'], ['clangarm64', 'bin'], ['usr', 'bin'], ['cmd'], ['bin']];
const GIT_ROOT_MARKERS = [['git-bash.exe'], ['etc', 'gitconfig'], ['mingw64'], ['ucrt64'], ['clangarm64']];
/** The Git for Windows root for a git.exe in one of the known layouts, else null (scoop shims, D:\tools\git.exe, a drive root: no guessing). */
function gitRootOf(git, P) {
  const dir = P.dirname(git);
  const segs = dir.split(/[\\/]+/).filter(Boolean).map(seg => seg.toLowerCase());
  const layout = GIT_LAYOUTS.find(parts => parts.length < segs.length && parts.every((part, i) => segs[segs.length - parts.length + i] === part));
  if (!layout) return null;
  let root = dir;
  for (let i = 0; i < layout.length; i++) root = P.dirname(root);
  return P.dirname(root) === root ? null : root; // a drive root (D:\bin\git.exe) is not a Git install
}
/**
 * Bash candidates derived from a located git.exe, only inside its own Git for Windows tree: the root comes from the
 * known layouts (Git\cmd, Git\bin, Git\mingw64\bin, Git\ucrt64\bin, Git\usr\bin), never from walking further up to
 * unrelated (often user-writable) directories such as D:\bin. Tries `bin\bash.exe` then `usr\bin\bash.exe`. With `exists`
 * the root must also carry a Git marker (git-bash.exe, etc\gitconfig, mingw64...) and only real files come back; without
 * it (injected fakes) just the root's `bin\bash.exe`.
 */
function gitBashCandidates(git, P, exists) {
  const root = gitRootOf(git, P);
  if (!root) return [];
  if (!exists) return [P.join(root, 'bin', 'bash.exe')];
  if (!GIT_ROOT_MARKERS.some(rel => exists(P.join(root, ...rel)))) return [];
  return [['bin', 'bash.exe'], ['usr', 'bin', 'bash.exe']].map(rel => P.join(root, ...rel)).filter(candidate => exists(candidate));
}

function resolveNpmCli(env = process.env, node = process.execPath, platform = process.platform) {
  let installedNpm;
  try { installedNpm = path.join(path.dirname(require.resolve('npm/package.json')), 'bin', 'npm-cli.js'); } catch { /* npm may only be available through its launcher */ }
  // Windows environment names are case-insensitive and a copied environment object keeps whatever case the process had
  // (vitest forks see NPM_EXECPATH), so the hint is looked up through the same case-folding reader findExecutable uses.
  const candidates = [
    require('./lib/portable-spawn').envValue(env, 'npm_execpath', platform),
    path.join(path.dirname(node), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.resolve(path.dirname(node), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    installedNpm,
  ].filter(Boolean);
  const cli = candidates.find(candidate => path.basename(candidate) === 'npm-cli.js' && fs.existsSync(candidate));
  if (!cli) throw new Error('Cannot locate npm-cli.js. Run through npm, or install npm beside the selected Node executable.');
  return path.resolve(cli);
}

/** { cli, version }: npm-cli.js plus the version it reports when run as `node npm-cli.js --version`. */
function resolveNpmInfo({ env = process.env, node = process.execPath, spawn = spawnSync, cli, timeout = 20000 } = {}) {
  const npmCli = cli || resolveNpmCli(env, node);
  const result = spawn(node, [npmCli, '--version'], { env, encoding: 'utf8', windowsHide: true, shell: false, timeout });
  if (result.error || result.status !== 0) throw new Error(`npm-cli.js at ${npmCli} did not run: ${result.error ? result.error.message : String(result.stderr || `exit ${result.status}`).trim()}`);
  return { cli: npmCli, version: String(result.stdout || '').trim().split(/\r?\n/).pop() || '' };
}

/** npx-cli.js lives beside npm-cli.js; run it as `node npx-cli.js`, never as npx/npx.cmd. */
function resolveNpxCli(env = process.env, node = process.execPath) {
  const npmCli = resolveNpmCli(env, node);
  const cli = path.join(path.dirname(npmCli), 'npx-cli.js');
  if (!fs.existsSync(cli)) throw new Error(`Cannot locate npx-cli.js beside ${npmCli}. Reinstall npm with the selected Node.`);
  return cli;
}

function validateModules(requiredModules) {
  if (!Array.isArray(requiredModules)) throw new TypeError('requiredModules must be an array of module names');
  for (const name of requiredModules) {
    if (typeof name !== 'string' || !MODULE_NAME.test(name)) throw new TypeError(`Invalid Python module name: ${JSON.stringify(name)}`);
  }
  return [...requiredModules];
}

function normalizeMinVersion(minVersion) {
  if (Array.isArray(minVersion) && minVersion.length === 2 && minVersion.every(part => Number.isInteger(part) && part >= 0)) return [minVersion[0], minVersion[1]];
  if (typeof minVersion === 'string' && /^\d+\.\d+$/.test(minVersion)) return minVersion.split('.').map(Number);
  throw new TypeError(`Invalid minVersion: ${JSON.stringify(minVersion)}`);
}

/**
 * Probe program (byte-identical to the port in src/hostInterpreters.ts; xplat-resolvers.test.ts
 * compares them). Module names are validated against MODULE_NAME above and then embedded as a
 * JSON list, so a hostile name can never become code. The version gate is an explicit comparison,
 * not an `assert`: python -O / PYTHONOPTIMIZE strips asserts and would accept any interpreter.
 * Resolver probes never add -I/-E.
 */
function pythonProbe(requiredModules = [], minVersion = [3, 10]) {
  const modules = validateModules(requiredModules);
  const [major, minor] = normalizeMinVersion(minVersion);
  return [
    'import importlib, json, sys',
    'missing = []',
    `for name in ${JSON.stringify(modules)}:`,
    '    try: importlib.import_module(name)',
    '    except Exception: missing.append(name)',
    'print(json.dumps({"executable": sys.executable, "platform": sys.platform, "version": ".".join(map(str, sys.version_info[:3])), "missing": missing}))',
    `if sys.version_info < (${major}, ${minor}): sys.stderr.write("Python ${major}.${minor}+ required\\n"); sys.exit(1)`,
    'if missing: sys.stderr.write("missing Python modules: " + ", ".join(missing) + "\\n"); sys.exit(1)',
  ].join('\n');
}
const PYTHON_PROBE = pythonProbe(DEV_MODULES, [3, 10]);

const PYTHON_CACHE = new Map();
function clearResolverCache(cache = PYTHON_CACHE) { cache.clear(); }

function venvPythonPath(root = ROOT, platform = process.platform) {
  return platform === 'win32'
    ? path.win32.join(root, '.venv-gate', 'Scripts', 'python.exe')
    : path.posix.join(root, '.venv-gate', 'bin', 'python');
}

/**
 * options: requiredModules (default [] - callers that need pytest etc. pass DEV_MODULES, or the
 * exact modules the script imports), minVersion ([major, minor] or 'major.minor'; default [3, 10]),
 * env, platform, spawn, find, cache (a Map; defaults to a process-wide per-module-set cache used
 * only with the real spawn), isolated (opt-in -I -S -B for the probe: the BHK path only), realpath
 * (return fs.realpath of sys.executable; venv interpreters are symlinks on POSIX, so it is off by
 * default), root, timeout. Returns { executable, version, platform }.
 */
function resolvePythonInfo(options = {}) {
  const {
    requiredModules = [], minVersion = [3, 10], env = process.env, platform = process.platform,
    isolated = false, realpath = false, root = ROOT, timeout = 15000,
  } = options;
  const modules = validateModules(requiredModules);
  const min = normalizeMinVersion(minVersion);
  const code = pythonProbe(modules, min);
  const spawn = options.spawn || spawnSync;
  const find = options.find || (name => lazyFind(name, env, platform));
  const cache = options.cache || (options.spawn ? null : PYTHON_CACHE);
  const key = JSON.stringify([[...modules].sort(), min, isolated, realpath, platform, root, env.EVOKORE_PYTHON || '', env.PATH || env.Path || '']);
  if (cache && cache.has(key)) return cache.get(key);

  const failures = [];
  const candidates = [];
  const consider = (label, command, prefix) => {
    const executable = isAbsoluteFor(platform, command) ? command : find(command);
    if (!executable) { failures.push(`${label}: not found`); return; }
    if (platform === 'win32' && WIN_PYTHON_STUB.test(winKey(executable))) { failures.push(`${label}: ${executable} is a Microsoft Store launcher stub`); return; }
    candidates.push({ label, executable, prefix });
  };
  if (env.EVOKORE_PYTHON) consider(env.EVOKORE_PYTHON, env.EVOKORE_PYTHON, []);
  else {
    const venvFound = find(venvPythonPath(root, platform));
    if (venvFound) candidates.push({ label: '.venv-gate', executable: venvFound, prefix: [] });
    if (platform === 'win32') { consider('python', 'python', []); consider('py -3', 'py', ['-3']); consider('python3', 'python3', []); }
    else { consider('python3', 'python3', []); consider('python', 'python', []); }
  }

  for (const { label, executable, prefix } of candidates) {
    const args = [...prefix, ...(isolated ? ['-I', '-S', '-B'] : []), '-c', code];
    const result = spawn(executable, args, { env: { ...env, PYTHONUTF8: '1' }, encoding: 'utf8', windowsHide: true, shell: false, timeout });
    try {
      if (result.error) throw result.error;
      let info;
      try { info = JSON.parse(String(result.stdout || '').trim().split(/\r?\n/).pop() || ''); } catch { info = undefined; }
      if (!info || typeof info !== 'object') throw new Error(result.status !== 0 ? String(result.stderr || `exit ${result.status}`).trim() : 'interpreter did not report its executable');
      // Re-checked here from the reported data, so a probe that was weakened or faked cannot pass.
      const [major, minor] = String(info.version || '').split('.').map(Number);
      if (!(major > min[0] || (major === min[0] && minor >= min[1]))) throw new Error(`Python ${info.version || '?'} is older than ${min.join('.')}`);
      if (Array.isArray(info.missing) && info.missing.length) throw new Error(`missing Python modules: ${info.missing.join(', ')}`);
      if (result.status !== 0) throw new Error(String(result.stderr || `exit ${result.status}`).trim());
      if (!info.executable) throw new Error('interpreter did not report its executable');
      if (platform === 'win32' && info.platform !== 'win32') throw new Error('interpreter is not native to Windows');
      if (platform === 'win32' && WIN_PYTHON_STUB.test(winKey(info.executable))) throw new Error('interpreter is a Microsoft Store launcher stub');
      const resolved = { executable: realpath ? fs.realpathSync(info.executable) : info.executable, version: info.version || '', platform: info.platform };
      if (cache) cache.set(key, resolved);
      return resolved;
    } catch (error) {
      failures.push(`${label}: ${error.message}`);
    }
  }
  const hasDev = DEV_MODULES.every(name => modules.includes(name));
  throw new Error(`No usable Python ${min.join('.')}+ with ${modules.length ? modules.join(', ') : 'no extra modules'}. Set EVOKORE_PYTHON to a verified interpreter${hasDev ? ', run "node scripts/run-local-ci.js --provision-python", or run "pip install -r requirements-dev.txt" with it (requirements-dev.txt lists the dev modules)' : ''}. ${failures.join('; ')}`);
}

function resolvePython(options = {}) { return resolvePythonInfo(options).executable; }

/**
 * Create <root>/.venv-gate with the dev requirements installed (S9-01). The base interpreter is
 * verified first (3.10+ with the stdlib venv module); a failed step throws with its stderr.
 * options: root, requirements (file), env, platform, spawn, find, log.
 */
function provisionPython(options = {}) {
  const { root = ROOT, env = process.env, platform = process.platform, log = console.log } = options;
  const spawn = options.spawn || spawnSync;
  const requirements = options.requirements || path.join(root, 'requirements-dev.txt');
  // The base interpreter must not be the venv being (re)built, and needs no dev modules yet.
  const baseEnv = { ...env }; delete baseEnv.EVOKORE_PYTHON;
  const base = options.base || resolvePythonInfo({ requiredModules: ['venv'], env: options.baseEnv || baseEnv, platform, spawn: options.spawn, find: options.find, cache: new Map(), root: path.join(root, '.no-venv') }).executable;
  const venvDir = path.join(root, '.venv-gate');
  const run = (label, command, args) => {
    log(`provision: ${label}`);
    const result = spawn(command, args, { cwd: root, env: { ...env, PYTHONUTF8: '1' }, encoding: 'utf8', windowsHide: true, shell: false, timeout: 600000 });
    if (result.error || result.status !== 0) throw new Error(`${label} failed: ${result.error ? result.error.message : `exit ${result.status}: ${String(result.stderr || '').trim()}`}`);
  };
  run(`python -m venv ${venvDir}`, base, ['-m', 'venv', venvDir]);
  const python = venvPythonPath(root, platform);
  run(`pip install -r ${requirements}`, python, ['-m', 'pip', 'install', '--disable-pip-version-check', '-r', requirements]);
  return python;
}

/**
 * Absolute native bash (M-03). Never a bare name, never System32/Sysnative/WindowsApps (WSL and
 * Store launchers), and on Windows it must report OSTYPE msys/mingw/cygwin when run.
 */
function resolveBash(options = {}) { return resolveBashInfo(options).executable; }

/** Like resolveBash, but also returns the BASH_VERSION the probe reported: { executable, version }. */
function resolveBashInfo({ env = process.env, platform = process.platform, spawn = spawnSync, find, exists, timeout = 15000 } = {}) {
  const win = platform === 'win32';
  const P = win ? path.win32 : path.posix;
  const locate = find || (name => lazyFind(name, env, platform));
  const locateAll = find ? name => [find(name)].filter(Boolean) : name => lazyFind(name, env, platform, { all: true });
  const present = exists || (spawn === spawnSync ? fs.existsSync : () => true);
  const gitExists = exists || (spawn === spawnSync ? fs.existsSync : undefined);
  const failures = [];
  const candidates = [];
  const add = candidate => { if (candidate && !candidates.some(known => winKey(known) === winKey(candidate))) candidates.push(candidate); };
  if (env.EVOKORE_BASH) {
    add(isAbsoluteFor(platform, env.EVOKORE_BASH) ? env.EVOKORE_BASH : locate(env.EVOKORE_BASH));
    if (!candidates.length) failures.push(`${env.EVOKORE_BASH}: not found`);
  } else if (win) {
    for (const root of [env.ProgramFiles, env.ProgramW6432, env['ProgramFiles(x86)']]) if (root) add(P.join(root, 'Git', 'bin', 'bash.exe'));
    if (env.LOCALAPPDATA) add(P.join(env.LOCALAPPDATA, 'Programs', 'Git', 'bin', 'bash.exe'));
    const git = locate('git');
    if (git) for (const found of gitBashCandidates(git, P, gitExists)) add(found);
    for (const found of locateAll('bash')) add(found);
  } else {
    for (const found of locateAll('bash')) add(found);
  }
  for (const command of candidates) {
    if (isWindowsLauncher(platform, command, env)) { failures.push(`${command}: rejected (System32/WindowsApps bash is the WSL launcher)`); continue; }
    if (!present(command)) { failures.push(`${command}: not found`); continue; }
    const result = spawn(command, ['--noprofile', '--norc', '-c', 'printf "%s\\n" "$BASH" "$OSTYPE" "$BASH_VERSION"'], { env, encoding: 'utf8', windowsHide: true, shell: false, timeout });
    const [reported, osType, version] = String(result.stdout || '').trim().split(/\r?\n/);
    if (result.status !== 0 || !reported || (win && !/^(msys|mingw|cygwin)/i.test(osType || ''))) {
      failures.push(`${command}: ${result.error ? result.error.message : `exit ${result.status}, OSTYPE=${osType || 'unknown'}`}`);
      continue;
    }
    return { executable: command, version: version || '', ostype: osType || '' };
  }
  throw new Error(`No usable ${win ? 'native Windows Bash (Git Bash/Cygwin; WSL Bash is unsupported)' : 'Bash'}. Set EVOKORE_BASH to its absolute path. ${failures.join('; ')}`);
}

/**
 * Container CLI for the gate and the container-backed tests (S4-5, X10). EVOKORE_CONTAINER_BIN
 * pins one (fail closed); otherwise docker then podman. A runtime counts only if
 * `info --format {{.ServerVersion}}` succeeds, so an installed CLI with no engine is a clear
 * failure. Returns { name, executable, version }.
 */
// A container CLI call is answered by the engine, which a loaded host (a full gate plus a second gate in WSL) can keep busy:
// `docker info` measured 76 s there, so a 20 s probe reported a running engine as missing and failed the gate at preflight.
const ENGINE_PROBE_TIMEOUT_MS = 120000;
function resolveContainerRuntime({ env = process.env, platform = process.platform, spawn = spawnSync, find, timeout = ENGINE_PROBE_TIMEOUT_MS } = {}) {
  const locate = find || (name => lazyFind(name, env, platform));
  const failures = [];
  const candidates = [];
  if (env.EVOKORE_CONTAINER_BIN) {
    const executable = isAbsoluteFor(platform, env.EVOKORE_CONTAINER_BIN) ? env.EVOKORE_CONTAINER_BIN : locate(env.EVOKORE_CONTAINER_BIN);
    if (executable) candidates.push({ name: /podman/i.test(path.basename(executable)) ? 'podman' : 'docker', executable });
    else failures.push(`${env.EVOKORE_CONTAINER_BIN}: not found`);
  } else {
    for (const name of ['docker', 'podman']) {
      const executable = locate(name);
      if (executable) candidates.push({ name, executable }); else failures.push(`${name}: not found on PATH`);
    }
  }
  for (const candidate of candidates) {
    const result = spawn(candidate.executable, ['info', '--format', '{{.ServerVersion}}'], { env, encoding: 'utf8', windowsHide: true, shell: false, timeout });
    if (result.status === 0 && !result.error) return { ...candidate, version: String(result.stdout || '').trim().split(/\r?\n/).pop() || '' };
    failures.push(`${candidate.executable}: ${result.error ? result.error.message : String(result.stderr || `exit ${result.status}`).trim().split(/\r?\n/).pop()}`);
  }
  throw new Error(`No usable container runtime (docker or podman). Start Docker Desktop with the Linux engine (Windows, and reachable from WSL), or the docker daemon (Linux), or set EVOKORE_CONTAINER_BIN to a working CLI. ${failures.join('; ')}`);
}

/** Make sure every image is local, pulling only the missing ones. Returns { present, pulled, failures }. */
function pullImages({ runtime, images, env = process.env, spawn = spawnSync, log = () => {}, timeout = 600000 }) {
  const out = { present: [], pulled: [], failures: [] };
  const run = args => spawn(runtime.executable, args, { env, encoding: 'utf8', windowsHide: true, shell: false, timeout });
  for (const image of images) {
    const inspect = run(['image', 'inspect', image]);
    if (inspect.status === 0 && !inspect.error) { out.present.push(image); continue; }
    log(`pulling ${image}`);
    const pull = run(['pull', image]);
    if (pull.status === 0 && !pull.error) out.pulled.push(image);
    else out.failures.push(`${image}: ${pull.error ? pull.error.message : String(pull.stderr || `exit ${pull.status}`).trim().split(/\r?\n/).pop()}`);
  }
  return out;
}

/**
 * The environment for a tool child. `requireContainers` is true ONLY for the full gate, whose preflight FAILS
 * without a container runtime; only then is EVOKORE_REQUIRE_CONTAINER_TESTS forced to '1'. Every other caller
 * (run-python, history-secret-policy, python-only modes) must not turn a missing runtime into a hard failure of
 * whatever test it happens to launch, so they never set it (an inherited value from the caller's own env still passes through).
 */
function childEnvironment(env, { bash, python, node = process.execPath, container, requireContainers = false }, platform = process.platform) {
  const result = { ...env, PYTHONUTF8: '1' };
  const pathApi = platform === 'win32' ? path.win32 : path;
  const selected = [bash, python, node].filter(Boolean).map(executable => pathApi.dirname(executable));
  if (platform === 'win32') {
    // Native spawn keeps only the first lexically sorted PATH alias. Preserve that source
    // and remove repeated directories: npm adds lifecycle paths,
    // and cmd.exe discards the WHOLE inherited PATH once it exceeds 8191 characters.
    const keys = Object.keys(result).filter(key => key.toLowerCase() === 'path').sort();
    const pathKey = keys[0] || 'PATH';
    const seen = new Set();
    const entries = [...selected, ...String(result[pathKey] || '').split(';')];
    result[pathKey] = entries.filter(entry => {
      const value = entry.trim().replace(/^"(.*)"$/, '$1');
      if (!value) return false;
      const normalized = pathApi.normalize(value);
      const key = (normalized.length > pathApi.parse(normalized).root.length ? normalized.replace(/\\+$/, '') : normalized).toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).join(';');
    for (const key of keys) if (key !== pathKey) delete result[key];
  } else result.PATH = [...new Set(selected), result.PATH || ''].join(':');
  if (python) result.EVOKORE_PYTHON = python;
  if (bash) result.EVOKORE_BASH = bash;
  // The gate requires a container runtime (its preflight stage FAILS without one), so the
  // container-backed tests must run, never skip, whether or not a runtime was found here.
  if (requireContainers) {
    result.EVOKORE_REQUIRE_CONTAINER_TESTS = '1';
    // Tests never skip for a missing Docker/Redis inside the gate: the caller's own EVOKORE_TEST_ALLOW_NO_REDIS (a stray shell variable)
    // must not reach the children, or the Redis-backed tests would skip while the gate reports green. Matched case-insensitively (win32 env).
    for (const key of Object.keys(result)) if (key.toUpperCase() === 'EVOKORE_TEST_ALLOW_NO_REDIS') delete result[key];
  }
  if (container) result.EVOKORE_CONTAINER_BIN = container.executable;
  return result;
}

/**
 * One-line tool banner with versions and paths, printed at the top of every gate run:
 * Node, Npm, Bash, Python (and the dev-module Python when it differs), Container, Platform.
 */
function describeTools({
  node = process.execPath, nodeVersion = process.version, npmCli, npmVersion, bash, bashVersion,
  python, pythonVersion, pythonDev, pythonDevVersion, container, platform = process.platform,
} = {}) {
  const part = (label, value, version) => `${label}=${value ? (version ? `${version} (${value})` : value) : 'UNAVAILABLE'}`;
  const parts = [
    part('Node', node, nodeVersion), part('Npm', npmCli, npmVersion), part('Bash', bash, bashVersion), part('Python', python, pythonVersion),
  ];
  if (pythonDev !== undefined && pythonDev !== python) parts.push(part('PythonDev', pythonDev, pythonDevVersion));
  parts.push(part('Container', container && container.executable, container && [container.name, container.version].filter(Boolean).join(' ')));
  return `Local gate tools: ${parts.join('; ')}; Platform=${platform}`;
}

/**
 * `node scripts/local-ci-tools.js --print-python [--modules a,b] | --print-npm-cli | --print-bash | --run-npm <args...>`
 * The print modes emit ONLY the absolute path of the resolved tool (diagnostics go to stderr, exit 1 on failure),
 * so a POSIX shell script can capture it with command substitution and use the same resolver the gate
 * uses (S1-6). --modules '' is the stdlib-only form. --run-npm inherits stdio, prepares the child PATH,
 * runs the physical npm-cli.js with the current Node and returns its exit status.
 */
function cli(argv = process.argv.slice(2), { out = s => process.stdout.write(s), err = s => process.stderr.write(s), env = process.env } = {}) {
  const [mode, ...rest] = argv;
  try {
    if (mode === '--print-python') {
      let modules = [];
      for (let i = 0; i < rest.length; i++) {
        if (rest[i] === '--modules') { const value = rest[++i]; if (value === undefined) throw new Error('--modules needs a comma-separated list (use "" for none)'); modules = value.split(',').map(s => s.trim()).filter(Boolean); }
        else throw new Error('unknown argument: ' + rest[i]);
      }
      out(resolvePythonInfo({ requiredModules: modules, env }).executable + '\n');
    } else if (mode === '--print-npm-cli' && !rest.length) out(resolveNpmCli(env) + '\n');
    else if (mode === '--print-bash' && !rest.length) out(resolveBash({ env }) + '\n');
    else if (mode === '--run-npm' && rest.length) {
      const childEnv = childEnvironment(env, {});
      const result = spawnSync(process.execPath, [resolveNpmCli(childEnv), ...rest], { env: childEnv, stdio: 'inherit', windowsHide: true, shell: false });
      if (result.error) throw result.error;
      return result.status === null ? 1 : result.status;
    } else { err('Usage: node scripts/local-ci-tools.js --print-python [--modules a,b] | --print-npm-cli | --print-bash | --run-npm <args...>\n'); return 2; }
    return 0;
  } catch (error) { err(error.message + '\n'); return 1; }
}

module.exports = {
  cli, resolveNpmCli, resolveNpmInfo, resolveBashInfo, resolveNpxCli, resolveBash, resolvePython, resolvePythonInfo, provisionPython,
  resolveContainerRuntime, ENGINE_PROBE_TIMEOUT_MS, pullImages, childEnvironment, describeTools, clearResolverCache,
  venvPythonPath, pythonProbe, DEV_MODULES, PYTHON_PROBE,
  isWindowsLauncher, windowsLauncherDirs, gitBashCandidates,
};
if (require.main === module) process.exitCode = cli();
