'use strict';

// Explicit delivery-criterion completion, independent of Stop policy and scores.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync, execFileSync } = require('child_process');
const privateFile = require('./lib/private-file');
const { resolveGit } = require('./lib/git-exec');
const { BIGINT, sameFileId } = require('./lib/file-identity');
const { TextDecoder } = require('util');

// No hard-coded interpreter path: the collector uses the shared resolver (src/hostInterpreters.ts),
// the same one the Windows collector uses. Isolation (-I -S -B) stays opt-in and BHK-only (policy X3).
// Stdlib modules the collector (tilldone-bhk-snapshot.py) imports itself; the probe runs under -S, so only
// stdlib can be proven. Modules of the pinned BHK checkout (session_delivery, ...) live outside the
// interpreter and are not probeable here. The probe is a fixed 2s `-I -S -B -c` program (it carries no repo data).
// POSIX containment of the discovery itself (S4-9): the interpreter probes run under a throwaway node leader that
// owns its own process group (detached), the same group-kill design as the collector below. The leader SIGKILLs its
// whole group right after it has written the answer, so a descendant forked by a hostile or broken interpreter on PATH
// dies with the probe; when the leader is wedged and killed by the outer deadline the group is swept by pid. A process
// that leaves the group with setsid is outside this bound (the S4-1 pid namespace is the tier for that; the probe is a
// fixed 2s program and does not run untrusted payloads). The Windows collector runs its discovery as a Job payload
// (scripts/bhk-windows-collector.js); win32 here resolves in-process and is only reached by tests.
const BHK_PYTHON_MODULES = ['json', 'subprocess', 'pathlib', 'sys'];
// The leader names the module list itself (BHK_PYTHON_MODULES, inlined as a literal) instead of trusting only the
// serialized options, so every resolvePythonInfo call in this file states requiredModules explicitly.
const PROBE_LEADER = "const {resolvePythonInfo}=require(process.argv[1]);const M=" + JSON.stringify(BHK_PYTHON_MODULES) + ";let out;try{const o=JSON.parse(process.argv[2]);out={ok:true,executable:resolvePythonInfo({...o,requiredModules:M}).executable}}catch(e){out={ok:false,message:String(e&&e.message||e)}}" +
  "require('fs').writeSync(1,JSON.stringify(out));if(process.platform!=='win32')try{process.kill(-process.pid,'SIGKILL')}catch{}";
// The group kill is kill(-pid), never kill(0). Node has no getpgid(); the negative-pid form is the same guard: it
// signals only a group whose id equals this leader's own pid. If the leader is NOT a group leader (it was started
// without `detached`, or setsid/setpgid did not take effect) no such group exists, the kernel answers ESRCH, and the
// catch swallows it, so a mis-spawned leader can never SIGKILL its caller's group. EPERM (a platform that refuses the
// signal) is swallowed the same way: the caller's by-pid sweep in resolveContained still runs.
function resolveContained(options, env) {
  const dist = path.join(__dirname, '..', 'dist', 'hostInterpreters.js');
  if (process.platform === 'win32') return require(dist).resolvePythonInfo({ ...options, requiredModules: BHK_PYTHON_MODULES, env });
  const run = spawnSync(process.execPath, ['-e', PROBE_LEADER, dist, JSON.stringify(options)], {
    detached: true, env, shell: false, timeout: 30000, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 65536 });
  // The leader normally swept the group itself; this covers a leader killed by the outer deadline.
  if (run.pid) { try { process.kill(-run.pid, 'SIGKILL'); } catch { /* group already gone */ } }
  let out;
  try { out = JSON.parse(String(run.stdout || '').trim()); } catch { /* handled below */ }
  if (!out) throw new Error('BHK Python probe failed' + (run.error ? ': ' + run.error.code : ''));
  if (!out.ok) throw new Error(out.message);
  return out;
}
let bhkPython;
// `resolve` is injectable for tests; the real resolution is cached per process (keyed on what selects it).
function resolveBhkPython({ resolve, env = process.env } = {}) {
  const key = [env.EVOKORE_PYTHON || '', env.PATH || env.Path || ''].join('\0');
  if (!resolve && bhkPython && bhkPython.key === key) return bhkPython.executable;
  // Lazy: dist ships with the package (scripts/ resolvers do not), and a missing build is a clear failure.
  const options = { requiredModules: BHK_PYTHON_MODULES, isolated: true, realpath: true, timeout: 2000 };
  const info = resolve ? resolve({ ...options, env }) : resolveContained(options, env);
  if (typeof info.executable !== 'string' || !path.isAbsolute(info.executable)) throw new Error('invalid native interpreter path');
  if (!resolve) bhkPython = { key, executable: info.executable };
  return info.executable;
}
const MAX_INPUT = 8 * 1024 * 1024;
const MAX_RESULT = 4 * 1024 * 1024;
const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const DIGEST = /^[a-f0-9]{64}$/;
const STATES = ['local-uncommitted', 'committed', 'pushed', 'pr-open', 'ci-on-latest', 'merged', 'nightly-cut', 'deployed'];
const FORMATS = ['plain', 'claude', 'omp', 'pi', 'hermes', 'muse', 'grok', 'codex', 'unknown'];
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function check(condition, message) { if (!condition) throw new Error(message); }
function keys(value, required, optional = []) {
  check(object(value) && required.every(key => Object.hasOwn(value, key)) &&
    Object.keys(value).every(key => required.includes(key) || optional.includes(key)), 'Invalid BHK contract keys');
}

// JSON.parse alone silently accepts duplicate keys. Parse keys before using any
// policy or result, including escaped spellings and nested objects.
function strictJson(bytes) {
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  let at = 0;
  const whitespace = () => { while (/[\t\r\n ]/.test(source[at] || '\0')) at++; };
  function string() {
    const start = at++;
    while (at < source.length) {
      const c = source[at++];
      if (c === '\\') at++;
      else if (c === '"') return JSON.parse(source.slice(start, at));
    }
    throw new Error('Truncated JSON string');
  }
  function value(depth) {
    check(depth < 80, 'JSON nesting limit exceeded');
    whitespace();
    if (source[at] === '"') return string();
    if (source[at] === '{' || source[at] === '[') {
      const isObject = source[at++] === '{';
      const close = isObject ? '}' : ']';
      const seen = new Set();
      whitespace();
      if (source[at] === close) { at++; return; }
      while (at < source.length) {
        whitespace();
        if (isObject) {
          check(source[at] === '"', 'Invalid JSON key');
          const key = string();
          check(!seen.has(key), 'Duplicate JSON field');
          seen.add(key);
          whitespace();
          check(source[at++] === ':', 'Invalid JSON separator');
        }
        value(depth + 1);
        whitespace();
        if (source[at] === close) { at++; return; }
        check(source[at++] === ',', 'Invalid JSON separator');
      }
      throw new Error('Truncated JSON object');
    }
    const token = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(source.slice(at));
    check(token, 'Invalid JSON value');
    check(!/^[\d-]/.test(token[0]) || Number.isFinite(Number(token[0])), 'Nonfinite JSON number');
    at += token[0].length;
  }
  value(0);
  whitespace();
  check(at === source.length, 'Trailing JSON content');
  return JSON.parse(source);
}

function readBounded(filename, maximum = MAX_INPUT) {
  // O_NOFOLLOW and O_NONBLOCK are undefined on win32 (a bitwise OR with undefined is 0), so the flags alone refuse nothing
  // there. lstat refuses a link on every OS, and the opened descriptor must be the very file lstat saw (dev/ino), so a link
  // swapped in between the check and the open is refused too (same design as src/sessionFileLock.ts).
  // bigint stats: a Number ino is lossy above 2^53 on NTFS (scripts/lib/file-identity.js); size is converted deliberately below.
  const link = fs.lstatSync(filename, BIGINT);
  check(!link.isSymbolicLink(), 'Input must be a bounded regular non-symlink file');
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const before = fs.fstatSync(fd, BIGINT);
    check(before.isFile() && before.size <= BigInt(maximum) && sameFileId(before, link), 'Input must be a bounded regular non-symlink file');
    const size = Number(before.size);
    const bytes = Buffer.alloc(size + 1);
    let count = 0;
    while (count < bytes.length) {
      const n = fs.readSync(fd, bytes, count, bytes.length - count, null);
      if (!n) break;
      count += n;
    }
    const after = fs.fstatSync(fd, BIGINT);
    check(count === size && after.size === before.size && after.mtimeMs === before.mtimeMs &&
      after.ctimeMs === before.ctimeMs, 'Input changed during capture');
    return bytes.subarray(0, count);
  } finally { fs.closeSync(fd); }
}

/**
 * Remove the private inputs directory. On win32 an AV/indexer hold raises EBUSY/EPERM/ENOTEMPTY, so the removal retries; a final
 * failure is reported on stderr and never thrown: it runs in a `finally`, where a throw would replace the body's real error and
 * skip the receipt write. `remove` is injectable for the test.
 */
function removeTemp(directory, remove = fs.rmSync) {
  try { remove(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch (failure) {
    process.stderr.write('tilldone-bhk: could not remove ' + directory + ' (' + String((failure && failure.code) || 'error') + '); remove it by hand\n');
  }
}

function git(repo, args, optional = false) {
  try {
    // Match BHK's local-only git_policy. Task/source identities must not inherit
    // alternate repository, index, replacement-object or command configuration.
    const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
    // An absolute git, never the bare name: on win32 the spawn would search the cwd before PATH (a planted git.exe).
    return execFileSync(resolveGit(environment), ['--no-replace-objects', '-C', repo,
      '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', ...args], {
      timeout: 3000, maxBuffer: MAX_INPUT, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...environment, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' }
    });
  } catch (error) {
    if (optional && error.status === 2) return Buffer.alloc(0);
    throw new Error('Git identity/checkout observation failed: ' + args[0]);
  }
}
const gitText = (repo, args, optional) => git(repo, args, optional).toString('utf8').trim();
function checkout(repo) {
  const root = fs.realpathSync(repo);
  check(fs.realpathSync(gitText(root, ['rev-parse', '--show-toplevel'])) === root, 'Use the exact repository worktree root');
  return { repo: root, git_dir: fs.realpathSync(gitText(root, ['rev-parse', '--absolute-git-dir'])) };
}

function sourceIdentity(root) {
  check(checkout(root).repo === root, 'BHK root identity changed');
  const base = path.join(root, 'v3.5/scripts');
  check(fs.statSync(path.join(base, 'bind_session_delivery.py')).isFile(), 'BHK CLI is missing');
  const digest = crypto.createHash('sha256');
  let total = 0;
  function walk(directory) {
    for (const name of fs.readdirSync(directory).sort()) {
      if (name === '__pycache__') continue;
      const filename = path.join(directory, name);
      const stat = fs.lstatSync(filename);
      check(!stat.isSymbolicLink(), 'BHK source must not contain symlinks');
      if (stat.isDirectory()) walk(filename);
      else if (name.endsWith('.py')) {
        const bytes = readBounded(filename, MAX_RESULT);
        total += bytes.length;
        check(total <= 32 * 1024 * 1024, 'BHK source exceeds bound');
        // Always '/': the digest is a recorded binding, so the same checkout must hash the same on every OS.
        digest.update(path.relative(base, filename).split(path.sep).join('/')).update('\0').update(bytes).update('\0');
      }
    }
  }
  walk(base);
  return { revision: gitText(root, ['rev-parse', 'HEAD']), sha256: digest.digest('hex') };
}

function declaration(bytes) {
  const d = strictJson(bytes);
  keys(d, ['version', 'sha', 'base_sha', 'origin', 'goal', 'target', 'permitted_stop', 'channels'],
    ['remote_ref', 'pr', 'required_checks', 'manager_merge_sha', 'global_scope']);
  check(d.version === 1 && SHA.test(d.sha) && SHA.test(d.base_sha), 'Invalid declaration version or full SHA');
  check(typeof d.origin === 'string' && !/[\r\n]/.test(d.origin) && typeof d.permitted_stop === 'boolean', 'Invalid origin/stop policy');
  check(['readonly', 'local-only', 'pipeline'].includes(d.goal) && STATES.includes(d.target) && object(d.channels), 'Invalid declared goal/target/channels');
  check(d.goal === 'pipeline' || STATES.slice(0, 2).includes(d.target), 'Local goal cannot require publication');
  // BHK independently validates every optional selector during collection.
  return d;
}

function register(options, taskId, sessionId) {
  check(options.root && options.repo && options.declaration && FORMATS.includes(options.sourceFormat), 'BHK registration requires root, repo, declaration and source-format');
  check(['allow', 'deny'].includes(options.network), 'BHK registration requires --bhk-network allow|deny');
  const root = fs.realpathSync(options.root);
  const identity = sourceIdentity(root);
  const repo = checkout(options.repo);
  const declarationPath = path.resolve(options.declaration);
  const bytes = readBounded(declarationPath, 1024 * 1024);
  const expected = declaration(bytes);
  check(gitText(repo.repo, ['rev-parse', 'HEAD']) === expected.sha &&
    gitText(repo.repo, ['remote', 'get-url', 'origin'], true) === expected.origin, 'Declaration does not match current repository SHA/origin');
  return {
    version: 1, criterion: 'delivery', task_id: taskId, session_id: sessionId,
    root, source_revision: identity.revision, source_sha256: identity.sha256,
    ...repo, declaration_path: declarationPath, declaration_sha256: hash(bytes),
    source_format: options.sourceFormat, allow_network: options.network === 'allow',
    expected: { sha: expected.sha, base_sha: expected.base_sha, origin: expected.origin, target: expected.target, goal: expected.goal }
  };
}

function validateBinding(binding, taskId, sessionId) {
  keys(binding, ['version', 'criterion', 'task_id', 'session_id', 'root', 'source_revision', 'source_sha256',
    'repo', 'git_dir', 'declaration_path', 'declaration_sha256', 'source_format', 'allow_network', 'expected']);
  check(binding.version === 1 && binding.criterion === 'delivery' && binding.task_id === taskId &&
    typeof taskId === 'string' && taskId.length <= 100 && binding.session_id === sessionId, 'BHK policy task/session identity mismatch');
  for (const key of ['root', 'repo', 'git_dir', 'declaration_path']) {
    check(typeof binding[key] === 'string' && binding[key].length <= 4096 && path.isAbsolute(binding[key]), 'BHK policy requires absolute bounded paths');
  }
  check(SHA.test(binding.source_revision) && DIGEST.test(binding.source_sha256) && DIGEST.test(binding.declaration_sha256) &&
    FORMATS.includes(binding.source_format) && typeof binding.allow_network === 'boolean', 'Malformed BHK source/transport policy');
  keys(binding.expected, ['sha', 'base_sha', 'origin', 'target', 'goal']);
  check(SHA.test(binding.expected.sha) && SHA.test(binding.expected.base_sha) && typeof binding.expected.origin === 'string' &&
    STATES.includes(binding.expected.target) && ['readonly', 'local-only', 'pipeline'].includes(binding.expected.goal), 'Malformed BHK expected identity');
}

async function observe(binding, declarationPath, cacheDirectory) {
  const identity = checkout(binding.repo);
  check(identity.repo === binding.repo && identity.git_dir === binding.git_dir, 'Repository identity changed');
  // Use the pinned collector's byte/index snapshot contract itself. Recreating
  // its digest with Git diff/status could omit hidden tracked changes or invoke
  // configured transforms, and would drift when the contract is repaired.
  const invocation = await runCollector([path.join(__dirname, 'tilldone-bhk-snapshot.py'),
    binding.root, binding.repo, declarationPath], { cacheDirectory });
  const result = strictJson(invocation.stdout);
  check(object(result), 'BHK final checkout observation is not an object');
  return { ...result, exit_code: invocation.status, signal: invocation.signal, stdout_sha256: hash(invocation.stdout) };
}

// A dedicated child process group bounds only this owned collector and its
// descendants. Cancellation/output overflow/deadline all reap that group.
function runCollector(argv, { timeoutMs = 15000, maxOutput = MAX_RESULT, cacheDirectory } = {}) {
  if (process.platform === 'win32') {
    const pythonArgs = ['-E', '-s', '-B'];
    if (cacheDirectory) pythonArgs.push('-X', 'pycache_prefix=' + cacheDirectory);
    return require('./bhk-windows-collector').runCollector([...pythonArgs, ...argv], { timeoutMs, maxOutput });
  }
  return new Promise((resolve, reject) => {
    // An empty private cache prefix prevents loading pre-existing .pyc bytes
    // that are outside the pinned Python-source digest. -B prevents new caches.
    const pythonArgs = ['-E', '-s', '-B'];
    if (cacheDirectory) pythonArgs.push('-X', 'pycache_prefix=' + cacheDirectory);
    let python;
    try { python = resolveBhkPython(); } catch (error) { reject(new Error('BHK Python unavailable: ' + error.message)); return; }
    const child = spawn(python, [...pythonArgs, ...argv], {
      detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }
    });
    const stdout = [], stderr = [];
    let count = 0, failure;
    const kill = () => { if (child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') failure ||= error; } } };
    const stop = message => { failure ||= new Error(message); kill(); };
    const interrupt = () => stop('BHK collection cancelled');
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', interrupt);
    const timer = setTimeout(() => stop('BHK collector deadline exceeded'), timeoutMs);
    function capture(chunks, bytes) {
      count += bytes.length;
      if (count > maxOutput) stop('BHK collector output limit exceeded');
      else chunks.push(bytes);
    }
    child.stdout.on('data', bytes => capture(stdout, bytes));
    child.stderr.on('data', bytes => capture(stderr, bytes));
    child.on('error', error => { failure ||= new Error('BHK Python unavailable: ' + error.code); });
    child.once('exit', () => {
      // Descendants can retain the pipes after Python exits. Reap the owned
      // group now so close can drain; a prior execution failure still wins.
      clearTimeout(timer);
      kill();
    });
    child.on('close', (status, signal) => {
      clearTimeout(timer);
      process.removeListener('SIGINT', interrupt);
      process.removeListener('SIGTERM', interrupt);
      if (failure) reject(failure);
      else resolve({ status, signal, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) });
    });
  });
}

// Windows has no POSIX mode bits: stat.mode never carries 0o077 information, so the POSIX check would pass for any
// directory. The equivalent is the shared owner-only DACL (scripts/lib/private-file.js, one policy for every script:
// the current user, SYSTEM and Administrators, inheritance removed), applied by SID with icacls from the absolute
// System32 path and then read back as SDDL and checked by SID and owner. This file used to carry its own copy
// (bare `whoami`/`icacls`, name-based parsing of localized text); there is now exactly one implementation.
function privateDirectory(directory, options = {}) {
  const platform = options.platform || process.platform, files = options.fs || fs;
  files.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = files.lstatSync(directory);
  // Refuse before icacls touches anything: a symlink/junction would redirect the ACL change.
  check(stat.isDirectory() && !stat.isSymbolicLink(), 'Receipt directory must be private and non-symlink');
  if (platform === 'win32') {
    const { exec, sddl, sid, env, owner, scratchDir } = options;
    // Test seams pass straight through; with none, the helper runs the real absolute-path icacls and the real owner read.
    try { privateFile.ensurePrivate(directory, { platform, fs: options.fs, exec, sddl, sid, env, owner, scratchDir, verify: true }); }
    catch (error) { throw new Error(`Receipt directory must be private to the current user: ${error.message}`); }
  } else check(!(stat.mode & 0o077), 'Receipt directory must be private and non-symlink');
}
function immutable(filename, bytes, options = {}) {
  const platform = options.platform || process.platform, files = options.fs || fs;
  const fd = files.openSync(filename, 'wx', 0o600);
  try { files.writeFileSync(fd, bytes); files.fsyncSync(fd); files.fchmodSync(fd, 0o400); }
  finally { files.closeSync(fd); }
  // POSIX makes the new directory entry durable by fsyncing the directory. Windows cannot open a
  // directory as a file descriptor (EISDIR/EPERM), so there the entry is best-effort durable only.
  let directory;
  try {
    directory = files.openSync(path.dirname(filename), 'r');
    files.fsyncSync(directory);
  } catch (error) {
    if (!(platform === 'win32' && (error.code === 'EPERM' || error.code === 'EISDIR'))) throw error;
  } finally { if (directory !== undefined) files.closeSync(directory); }
  return { path: filename, sha256: hash(bytes) };
}

function acceptance(result, binding, transcriptHash) {
  check(object(result) && result.version === 1 && result.scope === 'session-transcript' && result.ok === true &&
    Array.isArray(result.errors) && result.errors.length === 0 && result.delivered === true, 'BHK result is not a successful session-delivery observation');
  check(object(result.criteria) && result.criteria.delivery_claim_supported === true &&
    result.criteria.operator_target_reached === true, 'BHK operator delivery target remains unmet (stop permission is separate)');
  check(result.operator_target === binding.expected.target && object(result.claimed) && result.claimed.state === binding.expected.target &&
    typeof result.verified === 'boolean' && typeof result.claimed.verified === 'boolean', 'BHK returned target/claim/verification mismatch');
  check(object(result.snapshot) && result.snapshot.repo === binding.repo, 'BHK returned repository mismatch');
  for (const key of ['sha', 'base_sha', 'origin']) check(result.snapshot[key] === binding.expected[key], 'BHK returned ' + key + ' mismatch');
  check(object(result.session) && result.session.transcript_sha256 === transcriptHash, 'BHK captured transcript digest mismatch');
}

async function complete(task, sessionId, transcriptPath, sessionsDirectory, assertUnchanged) {
  const binding = task.bhk;
  validateBinding(binding, task.id, sessionId);
  check(transcriptPath, 'Protected delivery task requires --bhk-transcript FILE');
  const source = sourceIdentity(binding.root);
  check(source.revision === binding.source_revision && source.sha256 === binding.source_sha256, 'BHK source revision/bytes changed; explicit re-registration required');
  const declarationBytes = readBounded(binding.declaration_path, 1024 * 1024);
  check(hash(declarationBytes) === binding.declaration_sha256, 'Registered BHK declaration digest changed; explicit re-registration required');
  const declared = declaration(declarationBytes);
  for (const key of Object.keys(binding.expected)) check(declared[key] === binding.expected[key], 'Registered BHK declaration projection mismatch');
  const transcript = readBounded(transcriptPath);
  const transcriptHash = hash(transcript);
  const receipts = path.join(sessionsDirectory, 'bhk-receipts');
  privateDirectory(receipts);
  const temp = fs.mkdtempSync(path.join(receipts, '.inputs-'));
  const runId = crypto.randomUUID();
  const outputRelative = '.bhs-session/evokore-' + runId + '.json';
  const outputAbsolute = path.join(binding.git_dir, 'bhs-session', 'evokore-' + runId + '.json');
  let result = null, invocation = null, finalObservation = null, error = null, receipt;
  try {
    fs.writeFileSync(path.join(temp, 'declaration.json'), declarationBytes, { mode: 0o600, flag: 'wx' });
    fs.writeFileSync(path.join(temp, 'transcript.jsonl'), transcript, { mode: 0o600, flag: 'wx' });
    const argv = [path.join(binding.root, 'v3.5/scripts/bind_session_delivery.py'), '--repo', binding.repo,
      '--declaration', path.join(temp, 'declaration.json'), '--transcript', path.join(temp, 'transcript.jsonl'),
      '--source-format', binding.source_format, '--out', outputRelative];
    if (binding.allow_network) argv.push('--allow-network');
    invocation = await runCollector(argv, { cacheDirectory: path.join(temp, 'pycache') });
    try { result = strictJson(invocation.stdout); } catch (parseFailure) {
      const tail = invocation.stderr.toString('utf8').trim().split(/\r?\n/).slice(-3).join(' | ');
      throw new Error('BHK collector output was not valid JSON (exit ' + invocation.status + (tail ? '; stderr: ' + tail : '') + ')');
    }
    check(invocation.status === 0 && invocation.signal === null, 'BHK collector failed (exit ' + invocation.status + ')');
    acceptance(result, binding, transcriptHash);
    const retained = readBounded(outputAbsolute, MAX_RESULT);
    check(JSON.stringify(strictJson(retained)) === JSON.stringify(result), 'BHK private result differs from stdout');
    // A write-capable handle is held across the chmod: Windows FlushFileBuffers refuses a read-only handle.
    const fd = fs.openSync(outputAbsolute, 'r+');
    try { fs.chmodSync(outputAbsolute, 0o400); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    finalObservation = await observe(binding, path.join(temp, 'declaration.json'), path.join(temp, 'pycache'));
    check(finalObservation.exit_code === 0 && finalObservation.signal === null && finalObservation.version === 1 &&
      finalObservation.ok === true && object(finalObservation.snapshot) && Array.isArray(finalObservation.receipts), 'BHK final checkout observation failed');
    const current = finalObservation.snapshot;
    for (const key of ['repo', 'sha', 'base_sha', 'origin', 'range', 'dirty', 'status', 'worktree_sha256']) {
      check(Object.hasOwn(current, key) && current[key] === result.snapshot[key], 'Checkout changed after BHK observation: ' + key);
    }
    const endSource = sourceIdentity(binding.root);
    check(endSource.revision === source.revision && endSource.sha256 === source.sha256, 'BHK source changed during collection');
    assertUnchanged();
  } catch (failure) { error = failure; }
  finally { removeTemp(temp); }
  const record = {
    version: 1, criterion: 'delivery', outcome: error ? 'failed' : 'delivery-criterion-pass',
    session_id: sessionId, task_id: task.id, binding, transcript_sha256: transcriptHash,
    collected_at: new Date().toISOString(), collector_path: outputAbsolute,
    collector_stdout_sha256: invocation ? hash(invocation.stdout) : null,
    collector_exit_code: invocation ? invocation.status : null,
    error: error ? error.message : null, result, final_observation: finalObservation,
    // Routing is not execution of these skills, nor persistence of carried debt.
    next_action: error ? 'Resolve the reported criterion using triage-bug / brutal-honesty-validation, then retry with actual evidence; re-register changed operator policy explicitly.' : null
  };
  receipt = immutable(path.join(receipts, runId + '.json'), Buffer.from(JSON.stringify(record, null, 2) + '\n'));
  if (error) throw new Error(error.message + '; retained failure ' + receipt.path + ' sha256=' + receipt.sha256);
  assertUnchanged();
  return { ...receipt, criterion: 'delivery', verified: result.verified, transcript_sha256: transcriptHash,
    collector_path: outputAbsolute, source_revision: source.revision, source_sha256: source.sha256 };
}

module.exports = { register, validateBinding, complete, strictJson, readBounded, removeTemp, sourceIdentity, acceptance, runCollector, hash, privateDirectory, immutable, resolveBhkPython, PROBE_LEADER };
