/**
 * ContainerSandbox: Container-based skill execution isolation layer.
 *
 * Provides materially stronger execution boundaries than the default
 * subprocess sandbox by running skill code inside a Docker/Podman container
 * with:
 *   - Read-only root filesystem (writable /tmp only)
 *   - No network access (--network=none)
 *   - Memory limit (default 256MB)
 *   - CPU limit (default 1 CPU)
 *   - PID limit (100)
 *   - No new-privileges flag
 *   - Non-root user
 *   - Timeout enforcement via `docker kill` / `podman kill` on a named
 *     container started with `--init`
 *
 * Auto mode does not run on the host. Host execution requires
 * EVOKORE_SANDBOX_MODE=process.
 */

import { execFile as execFileCb, spawn } from "child_process";
import crypto from "crypto";
import { promisify } from "util";
import fsSync from "fs";
import path from "path";
import os from "os";
import { performance } from "node:perf_hooks";
import { runWindowsSandboxProcess } from "./WindowsProcessSandbox";
import { findAllExecutables, findExecutable, type FindExecutableOptions } from "./utils/findExecutable";
import { detectContainmentTier, type ContainmentTier } from "./sandbox/containment";
import { runPosixSandboxProcess } from "./sandbox/posixProcessSandbox";
import { InterpreterUnavailableError, resolveHostInterpreter, type HostInterpreterKind } from "./hostInterpreters";

const execFileAsync = promisify(execFileCb);

// Digests recorded from the local registry metadata on 2026-09-26.
// Tags are not used: a moved tag must not change what a skill runs.
export const SANDBOX_IMAGE_ALPINE = "alpine@sha256:28bd5fe8b56d1bd048e5babf5b10710ebe0bae67db86916198a6eec434943f8b";
const SANDBOX_IMAGE_NODE = "node@sha256:fb4cd12c85ee03686f6af5362a0b0d56d50c58a04632e6c0fb8363f609372293";
const SANDBOX_IMAGE_NODE_TYPESCRIPT = "node@sha256:0a7108bf6c7bf5de370ffb1a3ed6be93d405b43ff159f681a8d18c0e2bc2e402";
const SANDBOX_IMAGE_PYTHON = "python@sha256:4c47124a8391cb7a9f571164147d154777cf012a4ece5f86097130d7a4478111";

function appendCapped(current: string, chunk: Buffer, max: number): string {
  if (current.length >= max) return current;
  const next = current + chunk.toString("utf8");
  return next.length > max ? next.slice(0, max) : next;
}

// tsx is a pinned runtime dependency (S4-4). The CLI is found by Node's own resolution from this file, so a hoisted
// install (<consumer>/node_modules/tsx beside evokore-mcp) works as well as the repo's own node_modules; nothing here
// assumes it sits under <package>/node_modules.
// Node's resolution keeps walking up through ancestor node_modules, so the hit is only accepted when the resolved package's
// version equals the exact version this package pins in its own package.json (an unrelated ancestor/global tsx is refused).
export function tsxPinProblem(cli: string, ownManifestPath: string): string | null {
  let pinned: unknown;
  try { pinned = JSON.parse(fsSync.readFileSync(ownManifestPath, "utf8"))?.dependencies?.tsx; } catch { return `cannot read ${ownManifestPath}`; }
  if (typeof pinned !== "string" || !/^\d+\.\d+\.\d+$/.test(pinned)) return `${ownManifestPath} does not pin tsx to an exact version`;
  for (let dir = path.dirname(cli), parent = path.dirname(dir); ; dir = parent, parent = path.dirname(dir)) {
    try {
      const manifest = JSON.parse(fsSync.readFileSync(path.join(dir, "package.json"), "utf8"));
      if (manifest?.name === "tsx") return manifest.version === pinned ? null : `resolved tsx ${manifest.version} at ${dir}, pinned ${pinned}`;
    } catch { /* not a package directory: keep walking */ }
    if (parent === dir) return `no tsx package.json above ${cli}`;
  }
}

export function pinnedTsxCli(): string {
  let cli: string;
  try {
    cli = require.resolve("tsx/cli", { paths: [__dirname] });
  } catch {
    throw new Error(`Pinned tsx CLI cannot be resolved from ${__dirname}. tsx is a runtime dependency of evokore-mcp: reinstall it (npm ci) before executing TypeScript skills.`);
  }
  const problem = tsxPinProblem(cli, path.resolve(__dirname, "..", "package.json"));
  if (problem) throw new Error(`Pinned tsx CLI cannot be resolved from ${__dirname}: ${problem}. tsx is a runtime dependency of evokore-mcp: reinstall it (npm ci) before executing TypeScript skills.`);
  return cli;
}

// The package's own node_modules/.bin/tsx gets the same exact-pin check as the hoisted path; a drifted local tsx is refused, not used silently.
export function localTsxBinary(pkgRoot: string): string | null {
  const local = path.resolve(pkgRoot, "node_modules", ".bin", "tsx");
  if (!fsSync.existsSync(local)) return null;
  const problem = tsxPinProblem(path.resolve(pkgRoot, "node_modules", "tsx", "dist", "cli.mjs"), path.resolve(pkgRoot, "package.json"));
  if (problem) throw new Error(`Pinned tsx binary at ${local} is not the pinned tsx: ${problem}. tsx is a runtime dependency of evokore-mcp: reinstall it (npm ci) before executing TypeScript skills.`);
  return local;
}

export function pinnedTsxBinary(): string {
  const local = path.resolve(__dirname, "..", "node_modules", ".bin", "tsx");
  const checkedLocal = localTsxBinary(path.resolve(__dirname, ".."));
  if (checkedLocal) return checkedLocal;
  const hoisted = path.resolve(path.dirname(pinnedTsxCli()), "..", "..", ".bin", "tsx");
  if (!fsSync.existsSync(hoisted)) {
    throw new Error(`Pinned tsx binary is missing at ${local} and ${hoisted}. Run npm ci before executing TypeScript skills.`);
  }
  return hoisted;
}

const USER_ENV_KEY = /^[A-Z][A-Z0-9_]*$/;
const USER_ENV_EXACT_DENY = new Set([
  "PATH", "HOME", "BASH_ENV", "ENV", "SHELLOPTS", "BASHOPTS", "PS4", "RUBYOPT",
  "NODE_OPTIONS", "LD_PRELOAD", "LD_LIBRARY_PATH", "DYLD_LIBRARY_PATH",
  "PYTHONPATH", "SYSTEMROOT", "COMSPEC",
]);
const USER_ENV_PREFIX_DENY = [
  "BASH_FUNC_", "NODE_", "PYTHON", "PERL5", "LD_", "DYLD_", "NPM_CONFIG_",
];
const SANDBOX_BASELINE_ENV_KEYS = new Set([
  "PATH", "HOME", "USER", "SHELL", "LANG", "TERM", "TMPDIR", "TMP", "TEMP",
  "SYSTEMROOT", "COMSPEC", "WINDIR", "PROGRAMFILES", "APPDATA", "LOCALAPPDATA",
  "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS", "NODE_ENV",
  "EVOKORE_SANDBOX", "EVOKORE_SANDBOX_DIR", "EVOKORE_SESSION_ROLE", "EVOKORE_SESSION_ID",
]);

export function isAllowedUserEnvKey(key: string): boolean {
  if (key.toLowerCase().startsWith("npm_config_")) return false;
  if (key.toLowerCase().startsWith("bash_func_")) return false;
  if (!USER_ENV_KEY.test(key)) return false;
  if (USER_ENV_EXACT_DENY.has(key)) return false;
  return !USER_ENV_PREFIX_DENY.some((prefix) => key.startsWith(prefix));
}

/** Reject caller-supplied environment keys. Baseline keys are the sandbox's own. */
export function assertSandboxEnv(
  env: Record<string, string> | undefined,
  options?: { allowBaseline?: boolean },
): void {
  if (!env) return;
  for (const key of Object.keys(env)) {
    if (options?.allowBaseline && SANDBOX_BASELINE_ENV_KEYS.has(key)) continue;
    if (!isAllowedUserEnvKey(key)) {
      throw new Error(`Blocked environment variable override: ${key}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export type SandboxLanguage = "bash" | "sh" | "javascript" | "js" | "python" | "py" | "typescript" | "ts";

export interface SandboxOptions {
  language: SandboxLanguage;
  code: string;
  /** Execution timeout in milliseconds. */
  timeout: number;
  /** Maximum combined stdout+stderr in bytes. */
  maxOutputSize: number;
  /** Optional working directory inside the container (defaults to /tmp/sandbox). */
  workdir?: string;
  /** Optional environment variables passed to the sandbox process. */
  env?: Record<string, string>;
}

export interface SandboxResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut: boolean;
  /** Wall-clock execution time in milliseconds. */
  executionMs: number;
  /** Which sandbox backend was used. */
  sandboxType: "container" | "process";
  /** Process sandbox only: the containment tier that actually held the tree (S4-1). */
  containment?: ContainmentTier;
  /** Process sandbox only: why a stronger tier was not used, when that is the case. */
  containmentWarning?: string;
}

/** Label stamped on every sandbox container; tests and cleanup filter on it instead of an image. */
export const SANDBOX_CONTAINER_LABEL = "evokore.sandbox=1";

export type SandboxMode = "container" | "process" | "auto";

// ---------------------------------------------------------------------------
// Image mapping
// ---------------------------------------------------------------------------

/** Maps normalized language keys to container images and in-container commands. */
export interface ContainerImageSpec {
  image: string;
  command: string[];
  /** File extension for the temp script file. */
  ext: string;
}

export type CanonicalSandboxLanguage = "bash" | "javascript" | "typescript" | "python";

export interface ContainerResourceProfile {
  language: CanonicalSandboxLanguage;
  memoryMb: number;
  cpuLimit: number;
}

export interface ContainerSandboxWarmupResult {
  mode: SandboxMode;
  runtime: ContainerRuntime | null;
  attempted: boolean;
  candidateImages: string[];
  warmedImages: string[];
  failures: string[];
  skippedReason?: string;
}

export function getImageSpec(language: SandboxLanguage): ContainerImageSpec {
  const normalized = language.toLowerCase() as SandboxLanguage;
  switch (normalized) {
    case "bash":
    case "sh":
      return { image: SANDBOX_IMAGE_ALPINE, command: ["sh", "-e"], ext: ".sh" };
    case "javascript":
    case "js":
      return { image: SANDBOX_IMAGE_NODE, command: ["node"], ext: ".js" };
    case "typescript":
    case "ts":
      // Node 22 type-stripping. npx tsx cannot run here: the sandbox has no
      // network, and a host esbuild binary is not the Alpine musl build.
      return { image: SANDBOX_IMAGE_NODE_TYPESCRIPT, command: ["node", "--experimental-strip-types"], ext: ".ts" };
    case "python":
    case "py":
      return { image: SANDBOX_IMAGE_PYTHON, command: ["python3"], ext: ".py" };
    default:
      throw new Error("Unsupported container sandbox language: " + language);
  }
}

export function normalizeSandboxLanguage(language: SandboxLanguage): CanonicalSandboxLanguage {
  const normalized = language.toLowerCase() as SandboxLanguage;
  switch (normalized) {
    case "bash":
    case "sh":
      return "bash";
    case "javascript":
    case "js":
      return "javascript";
    case "typescript":
    case "ts":
      return "typescript";
    case "python":
    case "py":
      return "python";
    default:
      throw new Error("Unsupported container sandbox language: " + language);
  }
}

export function getSandboxImageNames(): string[] {
  return Array.from(new Set([
    getImageSpec("bash").image,
    getImageSpec("javascript").image,
    getImageSpec("typescript").image,
    getImageSpec("python").image,
  ]));
}

export function resolveSeccompProfilePath(explicit?: string): string | null {
  const rawValue = explicit ?? process.env.EVOKORE_SANDBOX_SECCOMP_PROFILE;
  const trimmedValue = rawValue?.trim();

  if (!trimmedValue) {
    return null;
  }

  const resolvedPath = path.isAbsolute(trimmedValue)
    ? trimmedValue
    : path.resolve(process.cwd(), trimmedValue);

  if (!fsSync.existsSync(resolvedPath)) {
    throw new Error(`EVOKORE_SANDBOX_SECCOMP_PROFILE does not exist: ${resolvedPath}`);
  }

  if (!fsSync.statSync(resolvedPath).isFile()) {
    throw new Error(`EVOKORE_SANDBOX_SECCOMP_PROFILE must point to a file: ${resolvedPath}`);
  }

  return resolvedPath;
}

// ---------------------------------------------------------------------------
// Container runtime detection
// ---------------------------------------------------------------------------

export type ContainerRuntime = "docker" | "podman";

let cachedRuntime: { runtime: ContainerRuntime; binary: string } | null | undefined;

/**
 * Detect whether a container runtime (Docker or Podman) is available and
 * responsive. Returns the runtime name and binary path, or null if neither
 * is available.
 *
 * The result is cached for the lifetime of the process so repeated calls
 * are essentially free.
 */
export async function detectContainerRuntime(): Promise<{ runtime: ContainerRuntime; binary: string } | null> {
  if (cachedRuntime !== undefined) return cachedRuntime;

  // EVOKORE_CONTAINER_BIN pins one CLI (fail closed: an unusable pin is "no runtime", never a
  // silent fall-through to another). Otherwise docker then podman. Every candidate is resolved to
  // an absolute path first, so the OS never searches for a bare name (Windows CWD / PATHEXT).
  const candidates = containerRuntimeCandidates();
  const pinRejection = candidates.length === 0 ? containerBinPinRejection() : null;
  if (pinRejection) process.stderr.write(`[container-sandbox] ${pinRejection}\n`);

  for (const candidate of candidates) {
    try {
      await execFileAsync(candidate.binary, ["info", "--format", "{{.ServerVersion}}"], {
        timeout: 5000,
        encoding: "utf8",
        windowsHide: true,
      });
      cachedRuntime = candidate;
      return cachedRuntime;
    } catch {
      // Not available or not responsive - try next.
    }
  }

  cachedRuntime = null;
  return null;
}

/** A Windows file CreateProcess can run directly. .cmd/.bat shims (docker.cmd, podman.bat) go through cmd.exe. */
export function isDirectWindowsExecutable(file: string): boolean {
  const ext = path.win32.extname(file).toLowerCase();
  return ext === ".exe" || ext === ".com";
}

/**
 * Find a container CLI as an absolute path that can be spawned with shell:false.
 *
 * The lookup passes `{ direct: true }` (findExecutable's .exe/.com-only mode, added on branch
 * xplat/wp-b; on a base without it the option is ignored). The guard below is the TS-side backstop
 * that does not depend on that option: on win32 a .cmd/.bat/.ps1 shim is never returned, even when it
 * is first on PATH, and the remaining PATH matches are scanned for a real .exe/.com.
 */
export function findContainerCli(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
  deps: {
    platform?: NodeJS.Platform;
    find?: (cmd: string, env: NodeJS.ProcessEnv, opts: FindExecutableOptions) => string | null;
    findAll?: (cmd: string, env: NodeJS.ProcessEnv, opts: FindExecutableOptions) => string[];
  } = {},
): string | null {
  const platform = deps.platform ?? process.platform;
  const find = deps.find ?? findExecutable;
  const first = find(name, env, { direct: true, platform } as FindExecutableOptions);
  if (platform !== "win32") return first;
  if (first && isDirectWindowsExecutable(first)) return first;
  for (const hit of (deps.findAll ?? findAllExecutables)(name, env, { platform })) {
    if (isDirectWindowsExecutable(hit)) return hit;
  }
  return null;
}

/** Docker/Podman candidates in probe order. EVOKORE_CONTAINER_BIN pins one (fail closed, never a fall-through). */
export function containerRuntimeCandidates(
  env: NodeJS.ProcessEnv = process.env,
  deps: Parameters<typeof findContainerCli>[2] = {},
): Array<{ runtime: ContainerRuntime; binary: string }> {
  const platform = deps.platform ?? process.platform;
  const pinned = env.EVOKORE_CONTAINER_BIN?.trim();
  const candidates: Array<{ runtime: ContainerRuntime; binary: string }> = [];
  if (pinned) {
    const absolute = (platform === "win32" ? path.win32 : path.posix).isAbsolute(pinned);
    const binary = absolute ? pinned : findContainerCli(pinned, env, deps);
    // An absolute pin that is a win32 shim is refused too: it would reach cmd.exe.
    if (binary && (platform !== "win32" || isDirectWindowsExecutable(binary))) {
      candidates.push({ runtime: /podman/i.test(path.basename(binary)) ? "podman" : "docker", binary });
    }
  } else {
    for (const runtime of ["docker", "podman"] as const) {
      const binary = findContainerCli(runtime, env, deps);
      if (binary) candidates.push({ runtime, binary });
    }
  }
  return candidates;
}

/**
 * Why an EVOKORE_CONTAINER_BIN pin produced no candidate, or null when there is no pin or it is usable.
 * containerRuntimeCandidates keeps returning [] for a rejected pin (backward compatible); this explains the [].
 */
export function containerBinPinRejection(
  env: NodeJS.ProcessEnv = process.env,
  deps: Parameters<typeof findContainerCli>[2] = {},
): string | null {
  const pinned = env.EVOKORE_CONTAINER_BIN?.trim();
  if (!pinned || containerRuntimeCandidates(env, deps).length > 0) return null;
  const platform = deps.platform ?? process.platform;
  const absolute = (platform === "win32" ? path.win32 : path.posix).isAbsolute(pinned);
  if (platform === "win32" && absolute && !isDirectWindowsExecutable(pinned)) {
    return `EVOKORE_CONTAINER_BIN=${pinned} is a ${path.win32.extname(pinned) || "extensionless"} file; on Windows only a .exe or .com container CLI is accepted (a .cmd/.bat shim would reach cmd.exe). Point it at docker.exe or podman.exe.`;
  }
  if (platform === "win32" && !absolute) {
    return `EVOKORE_CONTAINER_BIN=${pinned} did not resolve to a .exe or .com on PATH (a .cmd/.bat shim is never used). Set it to the full path of docker.exe or podman.exe.`;
  }
  return `EVOKORE_CONTAINER_BIN=${pinned} did not resolve to an executable; no other container CLI is tried while it is set.`;
}

/**
 * Convenience boolean wrapper used by tests and quick-checks.
 */
export async function isContainerRuntimeAvailable(): Promise<boolean> {
  return (await detectContainerRuntime()) !== null;
}

/**
 * Reset the cached runtime detection (useful for tests).
 */
export function resetRuntimeCache(): void {
  cachedRuntime = undefined;
}

// ---------------------------------------------------------------------------
// Security flag builder
// ---------------------------------------------------------------------------

export interface ContainerSecurityFlags {
  network: string;
  readOnly: boolean;
  memoryMb: number;
  cpuLimit: number;
  pidsLimit: number;
  noNewPrivileges: boolean;
  seccompProfile: string | null;
  user: string;
}

function parseMemoryLimit(value: string | undefined, fallback: number): number {
  const parsed = parseInt(value || "", 10);
  return Number.isFinite(parsed) && parsed >= 16 ? parsed : fallback;
}

function parseCpuLimit(value: string | undefined, fallback: number): number {
  const parsed = parseFloat(value || "");
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function getLanguageResourceEnvKeys(language: CanonicalSandboxLanguage): { memory: string; cpu: string } {
  const prefix = `EVOKORE_SANDBOX_${language.toUpperCase()}`;
  return {
    memory: `${prefix}_MEMORY_MB`,
    cpu: `${prefix}_CPU_LIMIT`,
  };
}

export function resolveContainerResourceProfile(
  language: SandboxLanguage,
  opts?: { defaultMemoryMb?: number; defaultCpuLimit?: number },
): ContainerResourceProfile {
  const normalizedLanguage = normalizeSandboxLanguage(language);
  const defaultMemoryMb = parseMemoryLimit(
    opts?.defaultMemoryMb !== undefined ? String(opts.defaultMemoryMb) : process.env.EVOKORE_SANDBOX_MEMORY_MB,
    256,
  );
  const defaultCpuLimit = parseCpuLimit(
    opts?.defaultCpuLimit !== undefined ? String(opts.defaultCpuLimit) : process.env.EVOKORE_SANDBOX_CPU_LIMIT,
    1,
  );
  const envKeys = getLanguageResourceEnvKeys(normalizedLanguage);

  return {
    language: normalizedLanguage,
    memoryMb: parseMemoryLimit(process.env[envKeys.memory], defaultMemoryMb),
    cpuLimit: parseCpuLimit(process.env[envKeys.cpu], defaultCpuLimit),
  };
}

/**
 * Build the Docker/Podman CLI security flags from options.
 * Exported for testing so that assertions can verify the exact flags without
 * needing a live container runtime.
 */
export function buildSecurityArgs(
  memoryMb: number = 256,
  cpuLimit: number = 1,
  seccompProfilePath: string | null = null,
): string[] {
  const args = [
    "--network=none",
    "--read-only",
    "--tmpfs", "/tmp:rw,noexec,size=64m",
    `--memory=${memoryMb}m`,
    `--cpus=${cpuLimit}`,
    "--pids-limit=100",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
  ];

  if (seccompProfilePath) {
    args.push(`--security-opt=seccomp=${seccompProfilePath}`);
  }

  args.push("--user=1000:1000");
  return args;
}

/**
 * Returns a descriptor of the security flags for test assertions
 * without requiring a live runtime.
 */
export function getSecurityFlagDescriptor(
  memoryMb: number = 256,
  cpuLimit: number = 1,
  seccompProfilePath: string | null = null,
): ContainerSecurityFlags {
  return {
    network: "none",
    readOnly: true,
    memoryMb,
    cpuLimit,
    pidsLimit: 100,
    noNewPrivileges: true,
    seccompProfile: seccompProfilePath,
    user: "1000:1000",
  };
}

export class ContainerCleanupError extends Error {
  constructor(public readonly containerName: string, public readonly hostDirectory?: string) {
    super(`Container cleanup unconfirmed: ${containerName} may still be running.${hostDirectory ? ` Retained host mount: ${hostDirectory}` : ""}`);
    this.name = "ContainerCleanupError";
  }
}

async function forceStopContainer(binary: string, containerName: string): Promise<boolean> {
  // Share a four-second command budget across cleanup and verification.
  // SIGKILL prevents an unresponsive CLI from ignoring the timeout signal.
  const deadline = performance.now() + 4000;
  const remaining = () => Math.max(1, Math.floor(Math.min(1250, deadline - performance.now())));
  let observedContainer = false;
  const outcomes: string[] = [];
  while (performance.now() < deadline) {
    // Forced removal already stops and removes the named container. Avoid a
    // redundant daemon round trip when it can confirm cleanup immediately.
    try {
      await execFileAsync(binary, ["rm", "-f", containerName], { timeout: remaining(), killSignal: "SIGKILL" });
      return true;
    } catch { outcomes.push("rm:failed"); }
    if (performance.now() >= deadline) break;
    try {
      await execFileAsync(binary, ["kill", containerName], { timeout: remaining(), killSignal: "SIGKILL" });
      observedContainer = true;
      outcomes.push("kill:ok");
    } catch { outcomes.push("kill:failed"); }
    if (performance.now() >= deadline) break;
    try {
      const { stdout } = await execFileAsync(binary, ["ps", "-a", "--filter", `name=^${containerName}$`, "--format", "{{.Names}}"], { timeout: remaining(), killSignal: "SIGKILL", encoding: "utf8" });
      if (stdout.trim()) {
        observedContainer = true;
        outcomes.push("query:present");
      } else {
        outcomes.push("query:absent");
        // Absence alone cannot prove that a daemon-side create request has
        // completed. Require evidence that this unique container existed.
        if (observedContainer) return true;
      }
    } catch { outcomes.push("query:failed"); }
    if (performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, Math.min(50, deadline - performance.now())));
  }
  console.error(`[EVOKORE-MCP] Container cleanup unconfirmed for ${containerName}: ${outcomes.slice(-12).join(", ")}`);
  return false;
}

function runNamedContainer(
  binary: string,
  runArgs: string[],
  containerName: string,
  options: SandboxOptions,
): Promise<{ stdout: string; stderr: string; exitCode: number; timedOut: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, runArgs, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let cleanup: Promise<boolean> | undefined;
    let launchClosed = false;
    const closed = new Promise<void>(resolve => child.once("close", () => { launchClosed = true; resolve(); }));

    const finish = async (exitCode: number, didTimeOut: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // Killing the container can close the run CLI before removal finishes.
      // Do not report completion or remove its host mount until cleanup settles.
      if (cleanup && !(await cleanup)) {
        reject(new ContainerCleanupError(containerName));
        return;
      }
      resolve({
        stdout: truncateOutput(stdout, options.maxOutputSize),
        stderr: truncateOutput(stderr, options.maxOutputSize),
        exitCode,
        timedOut: didTimeOut,
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      // Publish the promise before killing: close can fire synchronously in
      // test adapters and must still wait for cleanup. Reap the launch CLI
      // before any query is permitted to confirm container absence.
      cleanup = Promise.resolve().then(async () => {
        try { child.kill("SIGKILL"); } catch { /* CLI already gone */ }
        let reapTimer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([closed, new Promise<void>(resolve => { reapTimer = setTimeout(resolve, 1000); })]);
        if (reapTimer) clearTimeout(reapTimer);
        const removed = await forceStopContainer(binary, containerName);
        return launchClosed && removed;
      });
      // A failed reap must also settle the request: there may never be a
      // close event to drive finish, so cleanup completion is a second path.
      void cleanup.then(() => finish(-1, true));
    }, options.timeout);

    child.stdout?.on("data", (chunk: Buffer) => {
      stdout = appendCapped(stdout, chunk, options.maxOutputSize);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = appendCapped(stderr, chunk, options.maxOutputSize);
    });
    child.on("error", (err) => {
      stderr = appendCapped(stderr, Buffer.from(err.message), options.maxOutputSize);
      finish(1, timedOut);
    });
    child.on("close", (code) => {
      finish(timedOut ? -1 : (typeof code === "number" ? code : 1), timedOut);
    });
  });
}

// ---------------------------------------------------------------------------
// ContainerSandbox
// ---------------------------------------------------------------------------

/**
 * M-02: the container runs as --user=1000:1000 but mkdtemp makes the host dir 0700 owned by the host
 * uid, so on native Linux (root, a CI uid such as 1001, rootless podman) the mounted script is
 * unreadable. The directory name is random and the mount is read-only, so widen to 0755/0644. POSIX only;
 * Windows modes are not enforced for Docker Desktop file sharing. `fs` is injectable for tests.
 */
export function makeMountReadable(
  hostDir: string,
  scriptPath: string,
  deps: { platform?: NodeJS.Platform; chmodSync?: (target: string, mode: number) => void } = {},
): void {
  if ((deps.platform ?? process.platform) === "win32") return;
  const chmod = deps.chmodSync ?? fsSync.chmodSync;
  chmod(hostDir, 0o755);
  chmod(scriptPath, 0o644);
}

export class ContainerSandbox {
  private defaultMemoryMb: number;
  private defaultCpuLimit: number;
  private seccompProfilePath: string | null;

  constructor(opts?: { memoryMb?: number; cpuLimit?: number; seccompProfilePath?: string | null }) {
    this.defaultMemoryMb = parseMemoryLimit(
      opts?.memoryMb !== undefined ? String(opts.memoryMb) : process.env.EVOKORE_SANDBOX_MEMORY_MB,
      256,
    );
    this.defaultCpuLimit = parseCpuLimit(
      opts?.cpuLimit !== undefined ? String(opts.cpuLimit) : process.env.EVOKORE_SANDBOX_CPU_LIMIT,
      1,
    );
    this.seccompProfilePath = opts?.seccompProfilePath ?? resolveSeccompProfilePath();
  }

  /**
   * Execute code in a container sandbox.
   *
   * Throws if no container runtime is available (caller should handle
   * fallback or call `isContainerRuntimeAvailable()` first).
   */
  async execute(options: SandboxOptions): Promise<SandboxResult> {
    assertSandboxEnv(options.env, { allowBaseline: true });
    const runtime = await detectContainerRuntime();
    if (!runtime) {
      throw new Error("No container runtime (Docker/Podman) available");
    }

    return this.executeInContainer(runtime, options);
  }

  private async executeInContainer(
    runtime: { runtime: ContainerRuntime; binary: string },
    options: SandboxOptions,
  ): Promise<SandboxResult> {
    const spec = getImageSpec(options.language);
    const resourceProfile = resolveContainerResourceProfile(options.language, {
      defaultMemoryMb: this.defaultMemoryMb,
      defaultCpuLimit: this.defaultCpuLimit,
    });

    // Create a temp directory on the host to hold the script file.
    // This directory will be bind-mounted read-only into the container.
    const hostDir = fsSync.mkdtempSync(path.join(os.tmpdir(), "evokore-csandbox-"));
    const scriptName = `script${spec.ext}`;
    const scriptPath = path.join(hostDir, scriptName);
    fsSync.writeFileSync(scriptPath, options.code, "utf8");
    makeMountReadable(hostDir, scriptPath);

    const containerWorkdir = options.workdir || "/tmp/sandbox";
    const containerScript = `${containerWorkdir}/${scriptName}`;
    const containerName = `evokore-sbx-${crypto.randomBytes(8).toString("hex")}`;

    // Build docker/podman run command. --init makes PID 1 forward signals.
    // --name lets a timeout kill the container, not only the CLI process.
    const runArgs: string[] = [
      "run",
      "--rm",
      "--init",
      "--name", containerName,
      "--label", SANDBOX_CONTAINER_LABEL,
      ...buildSecurityArgs(resourceProfile.memoryMb, resourceProfile.cpuLimit, this.seccompProfilePath),
      // Bind-mount the host script directory as read-only
      "-v", `${hostDir}:${containerWorkdir}:ro`,
      "-w", "/tmp",
    ];

    // Ensure standard container PATH is set so executables like node, python3
    // are found even when running as non-root user with --entrypoint override.
    runArgs.push("-e", "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin");

    // Inject environment variables
    if (options.env) {
      for (const [key, value] of Object.entries(options.env)) {
        // Skip host PATH — container has its own PATH set above
        if (key === "PATH") continue;
        // Reject keys with unsafe characters (prevents argument injection)
        if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) continue;
        // Strip null bytes from value to prevent silent data loss
        const safeValue = String(value).replace(/\0/g, '');
        runArgs.push("-e", `${key}=${safeValue}`);
      }
    }
    runArgs.push("-e", "EVOKORE_SANDBOX=true");

    // Override the default entrypoint to run the command directly.
    // Images like node:20-alpine and python:3.12-alpine have
    // docker-entrypoint.sh which may not be accessible under --user
    // or --read-only constraints.
    runArgs.push("--entrypoint", spec.command[0]);

    // Image and remaining command args (skip command[0] since it's the entrypoint)
    runArgs.push(spec.image, ...spec.command.slice(1), containerScript);

    const start = Date.now();
    let retainHostDirectory = false;
    try {
      const result = await runNamedContainer(runtime.binary, runArgs, containerName, options);
      return {
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exitCode,
        timedOut: result.timedOut,
        executionMs: Date.now() - start,
        sandboxType: "container",
      };
    } catch (error) {
      if (error instanceof ContainerCleanupError) {
        retainHostDirectory = true;
        throw new ContainerCleanupError(containerName, hostDir);
      }
      throw error;
    } finally {
      try {
        if (!retainHostDirectory) fsSync.rmSync(hostDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Process fallback sandbox
// ---------------------------------------------------------------------------

/**
 * ProcessSandbox replicates the existing `executeCodeBlock` subprocess
 * model from SkillManager but implements the SandboxResult interface
 * so callers can use either backend interchangeably.
 */
async function runProcessGroup(
  command: string,
  args: string[],
  options: { cwd: string; env: Record<string, string>; timeout: number; maxOutputSize: number },
): Promise<{ stdout: string; stderr: string; exitCode: number; timedOut: boolean; containment: ContainmentTier; containmentWarning?: string }> {
  if (process.platform === "win32") {
    // Strict mode proves the Job Object dependency up front; otherwise this path is unchanged.
    detectContainmentTier();
    return { ...(await runWindowsSandboxProcess(command, args, options)), containment: "windows-job" };
  }
  // Throws ContainmentUnavailableError only under EVOKORE_SANDBOX_STRICT=1 with no real tier.
  const plan = detectContainmentTier();
  const result = await runPosixSandboxProcess(command, args, options, plan);
  // A Linux host where PR_SET_PDEATHSIG could not be set (no koffi, or musl without a matching libc) is still
  // contained (IPC disconnect + group/namespace kill) but loses the kernel parent-death backstop: say so.
  const pdeath = result.pdeathsigError ? `PR_SET_PDEATHSIG unavailable: ${result.pdeathsigError}; owner death is covered by the IPC disconnect only` : undefined;
  const warning = [plan.warning, pdeath].filter(Boolean).join("; ");
  return {
    stdout: truncateOutput(result.stdout, options.maxOutputSize),
    stderr: truncateOutput(result.stderr, options.maxOutputSize),
    exitCode: result.exitCode,
    timedOut: result.timedOut,
    containment: plan.tier,
    ...(warning ? { containmentWarning: warning } : {}),
  };
}

export interface ProcessExecutorSpec { kind: HostInterpreterKind; args: string[]; ext: string }

/**
 * Executor table of the process sandbox. `kind` is resolved to an absolute, verified path only for the
 * language being run (src/hostInterpreters.ts); never a bare name the OS would search. For javascript
 * and typescript that path is process.execPath (M-01), the runtime that is executing EVOKORE.
 */
export function processExecutors(tsxCli: string): Record<string, ProcessExecutorSpec> {
  return {
    "bash": { kind: "bash", args: ["--noprofile", "--norc", "-e"], ext: ".sh" },
    "sh": { kind: "sh", args: ["-e"], ext: ".sh" },
    "javascript": { kind: "node", args: ["--max-old-space-size=128"], ext: ".js" },
    "js": { kind: "node", args: ["--max-old-space-size=128"], ext: ".js" },
    "python": { kind: "python", args: [], ext: ".py" },
    "py": { kind: "python", args: [], ext: ".py" },
    // S4-3: tsx forwards only the arguments placed after its CLI path to the payload, so the heap
    // flag must follow the CLI. Before it, node receives the flag and tsx never passes it on.
    "typescript": { kind: "node", args: [tsxCli, "--max-old-space-size=128"], ext: ".ts" },
    "ts": { kind: "node", args: [tsxCli, "--max-old-space-size=128"], ext: ".ts" },
  };
}

export class ProcessSandbox {
  async execute(options: SandboxOptions): Promise<SandboxResult> {
    assertSandboxEnv(options.env, { allowBaseline: true });
    const lang = options.language.toLowerCase();
    const tsx = (lang === "typescript" || lang === "ts") ? pinnedTsxCli() : "";
    const executors = processExecutors(tsx);

    const spec = executors[lang];
    if (!spec) {
      throw new Error("Unsupported language for execution: " + options.language);
    }
    let command: string;
    try {
      command = resolveHostInterpreter(spec.kind);
    } catch (error) {
      if (!(error instanceof InterpreterUnavailableError)) throw error;
      // A missing interpreter is a clear, non-zero result, not a raw ENOENT from a spawn.
      return { stdout: "", stderr: error.message, exitCode: 127, timedOut: false, executionMs: 0, sandboxType: "process" };
    }
    const executor = { command, args: spec.args, ext: spec.ext };

    const sandboxDir = fsSync.mkdtempSync(path.join(os.tmpdir(), "evokore-sandbox-"));
    const tmpFile = path.join(sandboxDir, `script${executor.ext}`);
    fsSync.writeFileSync(tmpFile, options.code, "utf8");

    const env: Record<string, string> = {};
    if (options.env) {
      Object.assign(env, options.env);
    }
    env.EVOKORE_SANDBOX = "true";
    env.EVOKORE_SANDBOX_DIR = sandboxDir;

    // Carry over PATH and basic OS keys so executors resolve correctly.
    for (const key of ["PATH", "HOME", "USER", "SHELL", "LANG", "TERM", "TMPDIR", "TMP", "TEMP",
      "SYSTEMROOT", "COMSPEC", "WINDIR", "PROGRAMFILES", "APPDATA", "LOCALAPPDATA",
      "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS", "NODE_ENV"]) {
      if (process.env[key]) {
        env[key] = process.env[key]!;
      }
    }
    // Empty, not inherited. --noprofile/--norc do not stop BASH_ENV expansion.
    env.BASH_ENV = "";

    const start = Date.now();
    try {
      const result = await runProcessGroup(executor.command, [...executor.args, tmpFile], {
        cwd: sandboxDir,
        env,
        timeout: options.timeout,
        maxOutputSize: options.maxOutputSize,
      });
      return {
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exitCode,
        timedOut: result.timedOut,
        executionMs: Date.now() - start,
        sandboxType: "process",
        containment: result.containment,
        ...(result.containmentWarning ? { containmentWarning: result.containmentWarning } : {}),
      };
    } finally {
      try {
        fsSync.rmSync(sandboxDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Unified sandbox factory
// ---------------------------------------------------------------------------

/**
 * Resolve the effective sandbox mode from environment or explicit override.
 */
export function resolveSandboxMode(explicit?: SandboxMode): SandboxMode {
  if (explicit) return explicit;
  const envVal = (process.env.EVOKORE_SANDBOX_MODE || "auto").toLowerCase();
  if (envVal === "container" || envVal === "process" || envVal === "auto") {
    return envVal as SandboxMode;
  }
  console.error(`[EVOKORE] Unknown EVOKORE_SANDBOX_MODE '${envVal}', falling back to 'auto'.`);
  return "auto";
}

/**
 * Create a sandbox executor based on the resolved mode.
 *
 * - "container": always use ContainerSandbox (throws if runtime unavailable)
 * - "process": always use ProcessSandbox
 * - "auto": use ContainerSandbox, or refuse. Host execution is not implicit.
 */
export async function createSandbox(
  mode?: SandboxMode,
  opts?: { memoryMb?: number; cpuLimit?: number; seccompProfilePath?: string | null },
): Promise<{ sandbox: ContainerSandbox | ProcessSandbox; mode: SandboxMode }> {
  const resolved = resolveSandboxMode(mode);

  if (resolved === "process") {
    return { sandbox: new ProcessSandbox(), mode: "process" };
  }

  const runtimeAvailable = await isContainerRuntimeAvailable();

  if (resolved === "container") {
    if (!runtimeAvailable) {
      throw new Error(
        "EVOKORE_SANDBOX_MODE=container but no container runtime (Docker/Podman) is available."
      );
    }
    return { sandbox: new ContainerSandbox(opts), mode: "container" };
  }

  // auto mode
  if (runtimeAvailable) {
    return { sandbox: new ContainerSandbox(opts), mode: "container" };
  }

  throw new Error(
    "Refusing host execution. No container runtime (Docker/Podman) is available. " +
    "Set EVOKORE_SANDBOX_MODE=process to allow host execution explicitly."
  );
}

async function isContainerImagePresent(
  runtime: { runtime: ContainerRuntime; binary: string },
  image: string,
): Promise<boolean> {
  try {
    await execFileAsync(runtime.binary, ["image", "inspect", image], {
      timeout: 10000,
      encoding: "utf8",
    });
    return true;
  } catch {
    return false;
  }
}

export async function warmContainerSandboxImages(
  mode?: SandboxMode,
): Promise<ContainerSandboxWarmupResult> {
  const resolvedMode = resolveSandboxMode(mode);
  const candidateImages = getSandboxImageNames();

  if (resolvedMode === "process") {
    return {
      mode: resolvedMode,
      runtime: null,
      attempted: false,
      candidateImages,
      warmedImages: [],
      failures: [],
      skippedReason: "sandbox mode is set to process",
    };
  }

  const runtime = await detectContainerRuntime();
  if (!runtime) {
    return {
      mode: resolvedMode,
      runtime: null,
      attempted: false,
      candidateImages,
      warmedImages: [],
      failures: [],
      skippedReason: "no container runtime detected",
    };
  }

  const warmedImages: string[] = [];
  const failures: string[] = [];

  for (const image of candidateImages) {
    if (await isContainerImagePresent(runtime, image)) {
      warmedImages.push(image);
      continue;
    }

    try {
      await execFileAsync(runtime.binary, ["pull", image], {
        timeout: 300000,
        encoding: "utf8",
      });
      warmedImages.push(image);
    } catch (error: any) {
      failures.push(`${image}: ${error?.stderr || error?.message || "pull failed"}`);
    }
  }

  return {
    mode: resolvedMode,
    runtime: runtime.runtime,
    attempted: true,
    candidateImages,
    warmedImages,
    failures,
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function truncateOutput(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  // Truncate by converting to buffer, slicing, and converting back.
  // This is a rough truncation that may break multi-byte characters at the
  // boundary, but for log output that is acceptable.
  const buf = Buffer.from(text, "utf8").subarray(0, maxBytes);
  return buf.toString("utf8") + "\n[output truncated]";
}
