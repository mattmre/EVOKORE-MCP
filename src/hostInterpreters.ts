import fs from "fs";
import path from "path";
import { spawnSync } from "child_process";
import { findAllExecutables, findExecutable } from "./utils/findExecutable";

/**
 * Absolute, verified host interpreters for the process-sandbox executor table (S4-11, S8-6).
 *
 * Nothing here returns a bare `bash`/`sh`/`python3` for the OS to search: every result is an
 * absolute path that was probed (bash: native build, never the Windows WSL/WindowsApps launcher;
 * python: runs, is 3.10+, never a Store stub). This is a TypeScript port of the bash/python
 * resolution in scripts/local-ci-tools.js, which the local gate needs before dist exists; dist
 * cannot require scripts/, so the two are kept in step by tests/integration/xplat-resolvers.test.ts
 * (one fixture table, both implementations, and an identical probe program).
 *
 * A missing interpreter throws InterpreterUnavailableError whose message starts with
 * "interpreter unavailable:" so callers can surface one clear line instead of a raw ENOENT.
 *
 * Overrides: EVOKORE_BASH, EVOKORE_PYTHON (absolute path; fail closed when set but unusable).
 */
export type HostInterpreterKind = "bash" | "sh" | "node" | "python";

export class InterpreterUnavailableError extends Error {
  constructor(readonly kind: HostInterpreterKind, detail: string) {
    super(`interpreter unavailable: ${kind} - ${detail}`);
    this.name = "InterpreterUnavailableError";
  }
}

type Env = NodeJS.ProcessEnv;
/** The slice of a spawnSync result the resolvers read (injectable for tests). */
export interface ProbeResult { status?: number | null; stdout?: string | Buffer | null; stderr?: string | Buffer | null; error?: Error }
export type ProbeSpawn = (command: string, args: string[], options: Record<string, unknown>) => ProbeResult;

export const DEV_MODULES = ["pytest", "jsonschema", "yaml"];
const MODULE_NAME = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
// Normalised with backslashes + lower case before matching.
const WIN_BASH_LAUNCHER = /\\windows\\(?:system32|sysnative|syswow64)\\|\\windowsapps\\/;
const WIN_PYTHON_STUB = /\\microsoft\\windowsapps\\/;
const winKey = (value: string): string => String(value).replace(/\//g, "\\").toLowerCase();
const isAbsoluteFor = (platform: NodeJS.Platform, value: string): boolean => (platform === "win32" ? path.win32 : path.posix).isAbsolute(value);
const envGet = (env: Env, name: string): string | undefined => {
  if (env[name] !== undefined) return env[name];
  const key = Object.keys(env).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : env[key];
};

/** Lower-case `<SystemRoot|windir>\<system32|sysnative|syswow64>\` prefixes (SystemRoot need not be C:\Windows). Twin of scripts/local-ci-tools.js. */
export function windowsLauncherDirs(env: Env = {}): string[] {
  const dirs: string[] = [];
  for (const name of ["SystemRoot", "windir"]) {
    const root = envGet(env, name);
    if (typeof root !== "string" || !root.trim()) continue;
    const base = winKey(root.trim().replace(/^"(.*)"$/, "$1")).replace(/\\+$/, "");
    for (const sub of ["system32", "sysnative", "syswow64"]) { const dir = `${base}\\${sub}\\`; if (!dirs.includes(dir)) dirs.push(dir); }
  }
  return dirs;
}

/** True for the WSL/Store launcher locations: the hard-coded `\windows\system32` forms, anything under SystemRoot/windir, and WindowsApps. */
export function isWindowsLauncher(platform: NodeJS.Platform, value: string, env: Env = {}): boolean {
  if (platform !== "win32") return false;
  const key = winKey(value);
  return WIN_BASH_LAUNCHER.test(key) || windowsLauncherDirs(env).some((dir) => key.startsWith(dir));
}

// Where a git.exe sits below the Git for Windows root (longest first), and what marks a directory as that root.
const GIT_LAYOUTS: string[][] = [["mingw64", "bin"], ["ucrt64", "bin"], ["clangarm64", "bin"], ["usr", "bin"], ["cmd"], ["bin"]];
const GIT_ROOT_MARKERS: string[][] = [["git-bash.exe"], ["etc", "gitconfig"], ["mingw64"], ["ucrt64"], ["clangarm64"]];
/** The Git for Windows root for a git.exe in one of the known layouts, else null (scoop shims, D:\tools\git.exe, a drive root: no guessing). */
function gitRootOf(git: string, P: typeof path.win32): string | null {
  const dir = P.dirname(git);
  const segs = dir.split(/[\\/]+/).filter(Boolean).map((seg) => seg.toLowerCase());
  const layout = GIT_LAYOUTS.find((parts) => parts.length < segs.length && parts.every((part, i) => segs[segs.length - parts.length + i] === part));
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
export function gitBashCandidates(git: string, P: typeof path.win32, exists?: (candidate: string) => boolean): string[] {
  const root = gitRootOf(git, P);
  if (!root) return [];
  if (!exists) return [P.join(root, "bin", "bash.exe")];
  if (!GIT_ROOT_MARKERS.some((rel) => exists(P.join(root, ...rel)))) return [];
  return [["bin", "bash.exe"], ["usr", "bin", "bash.exe"]].map((rel) => P.join(root, ...rel)).filter((candidate) => exists(candidate));
}

const text = (value: unknown): string => (value == null ? "" : String(value));
const lastLine = (value: unknown): string => text(value).trim().split(/\r?\n/).pop() || "";
const defaultSpawn: ProbeSpawn = (command, args, options) => spawnSync(command, args, options as never) as ProbeResult;

export type MinVersion = readonly [number, number] | string;

function normalizeMinVersion(minVersion: MinVersion): [number, number] {
  if (Array.isArray(minVersion) && minVersion.length === 2 && minVersion.every((part) => Number.isInteger(part) && part >= 0)) return [minVersion[0], minVersion[1]];
  if (typeof minVersion === "string" && /^\d+\.\d+$/.test(minVersion)) return minVersion.split(".").map(Number) as [number, number];
  throw new TypeError(`Invalid minVersion: ${JSON.stringify(minVersion)}`);
}

function validateModules(requiredModules: unknown): string[] {
  if (!Array.isArray(requiredModules)) throw new TypeError("requiredModules must be an array of module names");
  for (const name of requiredModules) {
    if (typeof name !== "string" || !MODULE_NAME.test(name)) throw new TypeError(`Invalid Python module name: ${JSON.stringify(name)}`);
  }
  return [...requiredModules];
}

/**
 * Probe program (byte-identical to scripts/local-ci-tools.js pythonProbe). Module names are
 * validated and embedded as a JSON list, so a hostile name can never become code. The version
 * gate is an explicit comparison, not an `assert` (python -O / PYTHONOPTIMIZE would strip that).
 * Resolver probes never add -I/-E.
 */
export function pythonProbe(requiredModules: readonly string[] = [], minVersion: MinVersion = [3, 10]): string {
  const modules = validateModules(requiredModules);
  const [major, minor] = normalizeMinVersion(minVersion);
  return [
    "import importlib, json, sys",
    "missing = []",
    `for name in ${JSON.stringify(modules)}:`,
    "    try: importlib.import_module(name)",
    "    except Exception: missing.append(name)",
    'print(json.dumps({"executable": sys.executable, "platform": sys.platform, "version": ".".join(map(str, sys.version_info[:3])), "missing": missing}))',
    `if sys.version_info < (${major}, ${minor}): sys.stderr.write("Python ${major}.${minor}+ required\\n"); sys.exit(1)`,
    'if missing: sys.stderr.write("missing Python modules: " + ", ".join(missing) + "\\n"); sys.exit(1)',
  ].join("\n");
}

export function venvPythonPath(root: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? path.win32.join(root, ".venv-gate", "Scripts", "python.exe") : path.posix.join(root, ".venv-gate", "bin", "python");
}

const ROOT = path.resolve(__dirname, "..");

export interface ResolvePythonOptions {
  requiredModules?: readonly string[];
  minVersion?: MinVersion;
  env?: Env;
  platform?: NodeJS.Platform;
  /** Opt-in -I -S -B for the probe (the BHK path only). */
  isolated?: boolean;
  /** Return fs.realpath of sys.executable. */
  realpath?: boolean;
  root?: string;
  timeout?: number;
  spawn?: ProbeSpawn;
  find?: (name: string) => string | null;
}
export interface PythonInfo { executable: string; version: string; platform: string }

/** Absolute Python meeting minVersion with requiredModules importable, or throws with every failure. */
export function resolvePythonInfo(options: ResolvePythonOptions = {}): PythonInfo {
  const {
    requiredModules = [], minVersion = [3, 10], env = process.env, platform = process.platform,
    isolated = false, realpath = false, root = ROOT, timeout = 15000,
  } = options;
  const modules = validateModules(requiredModules);
  const min = normalizeMinVersion(minVersion);
  const code = pythonProbe(modules, min);
  const spawn = options.spawn ?? defaultSpawn;
  const find = options.find ?? ((name: string) => findExecutable(name, env, { platform, direct: true }));

  const failures: string[] = [];
  const candidates: Array<{ label: string; executable: string; prefix: string[] }> = [];
  const consider = (label: string, command: string, prefix: string[]): void => {
    const executable = isAbsoluteFor(platform, command) ? command : find(command);
    if (!executable) { failures.push(`${label}: not found`); return; }
    if (platform === "win32" && WIN_PYTHON_STUB.test(winKey(executable))) { failures.push(`${label}: ${executable} is a Microsoft Store launcher stub`); return; }
    candidates.push({ label, executable, prefix });
  };
  if (env.EVOKORE_PYTHON) consider(env.EVOKORE_PYTHON, env.EVOKORE_PYTHON, []);
  else {
    const venv = find(venvPythonPath(root, platform));
    if (venv) candidates.push({ label: ".venv-gate", executable: venv, prefix: [] });
    if (platform === "win32") { consider("python", "python", []); consider("py -3", "py", ["-3"]); consider("python3", "python3", []); }
    else { consider("python3", "python3", []); consider("python", "python", []); }
  }

  for (const { label, executable, prefix } of candidates) {
    const args = [...prefix, ...(isolated ? ["-I", "-S", "-B"] : []), "-c", code];
    const result = spawn(executable, args, { env: { ...env, PYTHONUTF8: "1" }, encoding: "utf8", windowsHide: true, shell: false, timeout });
    try {
      if (result.error) throw result.error;
      let info: { executable?: string; platform?: string; version?: string; missing?: string[] } | undefined;
      try { info = JSON.parse(lastLine(result.stdout)); } catch { info = undefined; }
      if (!info || typeof info !== "object") throw new Error(result.status !== 0 ? text(result.stderr).trim() || `exit ${result.status}` : "interpreter did not report its executable");
      // Re-checked here from the reported data, so a probe that was weakened or faked cannot pass.
      const [major, minor] = text(info.version).split(".").map(Number);
      if (!(major > min[0] || (major === min[0] && minor >= min[1]))) throw new Error(`Python ${info.version || "?"} is older than ${min.join(".")}`);
      if (Array.isArray(info.missing) && info.missing.length) throw new Error(`missing Python modules: ${info.missing.join(", ")}`);
      if (result.status !== 0) throw new Error(text(result.stderr).trim() || `exit ${result.status}`);
      if (!info.executable) throw new Error("interpreter did not report its executable");
      if (platform === "win32" && info.platform !== "win32") throw new Error("interpreter is not native to Windows");
      if (platform === "win32" && WIN_PYTHON_STUB.test(winKey(info.executable))) throw new Error("interpreter is a Microsoft Store launcher stub");
      return { executable: realpath ? fs.realpathSync(info.executable) : info.executable, version: info.version || "", platform: info.platform || "" };
    } catch (error) {
      failures.push(`${label}: ${(error as Error).message}`);
    }
  }
  throw new Error(`No usable Python ${min.join(".")}+ with ${modules.length ? modules.join(", ") : "no extra modules"}. Set EVOKORE_PYTHON to a verified interpreter. ${failures.join("; ")}`);
}

export function resolvePython(options: ResolvePythonOptions = {}): string {
  return resolvePythonInfo(options).executable;
}

export interface ResolveBashOptions {
  env?: Env;
  platform?: NodeJS.Platform;
  spawn?: ProbeSpawn;
  find?: (name: string) => string | null;
  /** Every PATH hit; defaults to the in-process walk (or [find(name)] when find is injected). */
  findAll?: (name: string) => string[];
  exists?: (candidate: string) => boolean;
  timeout?: number;
}

/**
 * Absolute native bash (M-03). Never a bare name, never System32/Sysnative/WindowsApps (WSL and
 * Store launchers), and on Windows it must report OSTYPE msys/mingw/cygwin when run.
 */
export function resolveBash(options: ResolveBashOptions = {}): string {
  const { env = process.env, platform = process.platform, timeout = 15000 } = options;
  const win = platform === "win32";
  const P = win ? path.win32 : path.posix;
  const spawn = options.spawn ?? defaultSpawn;
  // Spawned without a shell, so the PATH walk is direct-spawn mode (win32: .exe/.com only).
  const locate = options.find ?? ((name: string) => findExecutable(name, env, { platform, direct: true }));
  const locateAll = options.findAll ?? (options.find ? (name: string) => [options.find!(name)].filter((hit): hit is string => !!hit) : (name: string) => findAllExecutables(name, env, { platform, direct: true }));
  const present = options.exists ?? (options.spawn ? () => true : fs.existsSync);
  const gitExists = options.exists ?? (options.spawn ? undefined : fs.existsSync);
  const failures: string[] = [];
  const candidates: string[] = [];
  const add = (candidate: string | null | undefined): void => { if (candidate && !candidates.some((known) => winKey(known) === winKey(candidate))) candidates.push(candidate); };
  if (env.EVOKORE_BASH) {
    add(isAbsoluteFor(platform, env.EVOKORE_BASH) ? env.EVOKORE_BASH : locate(env.EVOKORE_BASH));
    if (!candidates.length) failures.push(`${env.EVOKORE_BASH}: not found`);
  } else if (win) {
    for (const root of [env.ProgramFiles, env.ProgramW6432, env["ProgramFiles(x86)"]]) if (root) add(P.join(root, "Git", "bin", "bash.exe"));
    if (env.LOCALAPPDATA) add(P.join(env.LOCALAPPDATA, "Programs", "Git", "bin", "bash.exe"));
    const git = locate("git");
    if (git) for (const found of gitBashCandidates(git, P as typeof path.win32, gitExists)) add(found);
    for (const found of locateAll("bash")) add(found);
  } else {
    for (const found of locateAll("bash")) add(found);
  }
  for (const command of candidates) {
    if (isWindowsLauncher(platform, command, env)) { failures.push(`${command}: rejected (System32/WindowsApps bash is the WSL launcher)`); continue; }
    if (!present(command)) { failures.push(`${command}: not found`); continue; }
    const result = spawn(command, ["--noprofile", "--norc", "-c", 'printf "%s\\n" "$BASH" "$OSTYPE" "$BASH_VERSION"'], { env, encoding: "utf8", windowsHide: true, shell: false, timeout });
    const [reported, osType] = text(result.stdout).trim().split(/\r?\n/);
    if (result.status !== 0 || !reported || (win && !/^(msys|mingw|cygwin)/i.test(osType || ""))) {
      failures.push(`${command}: ${result.error ? result.error.message : `exit ${result.status}, OSTYPE=${osType || "unknown"}`}`);
      continue;
    }
    return command;
  }
  throw new Error(`No usable ${win ? "native Windows Bash (Git Bash/Cygwin; WSL Bash is unsupported)" : "Bash"}. Set EVOKORE_BASH to its absolute path. ${failures.join("; ")}`);
}

export interface HostInterpreterDeps {
  platform?: NodeJS.Platform;
  env?: Env;
  spawn?: ProbeSpawn;
  /** Verified native bash (absolute) or throws. Default: resolveBash with the deps above. */
  resolveBash?: () => string;
  /** Verified Python 3.10+ (absolute) or throws. Default: resolvePython with the deps above. */
  resolvePython?: () => string;
  /** PATH lookup (bash/python/sh). Default: findExecutable. */
  find?: (name: string) => string | null;
  /** File existence check (bash candidates, sh fallbacks). Default: fs.existsSync. */
  exists?: (candidate: string) => boolean;
}

// Results (successes AND failures) per kind, keyed on everything the resolution reads from the
// environment, so an EVOKORE_BASH / EVOKORE_PYTHON / PATH change in a long-running server takes
// effect while a host that simply has no interpreter does not re-run the full probe per call.
const cache = new Map<string, string | InterpreterUnavailableError>();

export function resetHostInterpreterCache(): void {
  cache.clear();
}

function cacheKey(kind: HostInterpreterKind, env: Env, platform: NodeJS.Platform): string {
  const pathValue = Object.keys(env).filter((key) => key.toLowerCase() === "path").map((key) => env[key]).join("\0");
  return JSON.stringify([kind, platform, env.EVOKORE_BASH || "", env.EVOKORE_PYTHON || "", pathValue]);
}

function resolveSh(deps: HostInterpreterDeps, bash: () => string): string {
  const platform = deps.platform ?? process.platform;
  const exists = deps.exists ?? fs.existsSync;
  if (platform === "win32") {
    // No system sh on Windows: use the one that ships beside the verified Git Bash.
    const root = path.win32.dirname(bash());
    for (const candidate of [path.win32.join(root, "sh.exe"), path.win32.join(root, "..", "usr", "bin", "sh.exe")]) {
      if (exists(candidate)) return path.win32.normalize(candidate);
    }
    throw new InterpreterUnavailableError("sh", `no sh.exe beside ${root}`);
  }
  const found = (deps.find ?? ((name: string) => findExecutable(name, deps.env ?? process.env, { platform, direct: true })))("sh");
  if (found) return found;
  if (exists("/bin/sh")) return "/bin/sh";
  throw new InterpreterUnavailableError("sh", "not found on PATH or at /bin/sh");
}

function resolveUncached(kind: HostInterpreterKind, deps: HostInterpreterDeps): string {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const bash = deps.resolveBash ?? (() => resolveBash({ env, platform, spawn: deps.spawn, find: deps.find, exists: deps.exists }));
  switch (kind) {
    case "node":
      return process.execPath;
    case "bash":
      return bash();
    case "sh":
      return resolveSh(deps, bash);
    case "python":
      return (deps.resolvePython ?? (() => resolvePython({ env, platform, spawn: deps.spawn, find: deps.find })))();
    default:
      throw new Error("unsupported interpreter kind " + String(kind));
  }
}

export function resolveHostInterpreter(kind: HostInterpreterKind, deps: HostInterpreterDeps = {}): string {
  // Injected deps are test doubles: never cached, so they cannot leak into the process-wide cache.
  const injected = Object.keys(deps).length > 0;
  const key = injected ? "" : cacheKey(kind, process.env, process.platform);
  const hit = injected ? undefined : cache.get(key);
  if (hit instanceof InterpreterUnavailableError) throw hit;
  if (hit) return hit;
  let resolved: string;
  try {
    resolved = resolveUncached(kind, deps);
  } catch (error) {
    const failure = error instanceof InterpreterUnavailableError ? error : new InterpreterUnavailableError(kind, (error as Error).message);
    if (!injected) cache.set(key, failure);
    throw failure;
  }
  if (!injected) cache.set(key, resolved);
  return resolved;
}
