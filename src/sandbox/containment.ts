import { spawnSync } from "node:child_process";
import { findExecutable } from "../utils/findExecutable";

/**
 * Process-sandbox containment tiers (plan item S4-1, decision X5).
 *
 *   windows-job   a koffi Job Object (KILL_ON_JOB_CLOSE) holds the whole tree. Unchanged path.
 *   linux-pidns   the payload runs inside a PID namespace whose init (the supervisor) dies with
 *                 the owner: `bwrap --unshare-pid --die-with-parent --new-session` or
 *                 `unshare --user --map-root-user --pid --fork --kill-child`. Killing the init
 *                 kills every descendant, including ones that left the process group (setsid).
 *   pgroup        a detached process group, killed by process.kill(-pid). Floor when no namespace
 *                 wrapper works, and the only tier on non-Linux POSIX hosts.
 *
 * Detection never assumes: each Linux wrapper is probed by running a no-op through it, because a
 * wrapper binary can exist while user namespaces are disabled (hardened kernels, default Docker
 * seccomp, some CI runners). EVOKORE_SANDBOX_STRICT=1 fails closed when no real tier is available.
 */
export type ContainmentTier = "windows-job" | "linux-pidns" | "pgroup";

export interface ContainmentPlan {
  tier: ContainmentTier;
  /** Which mechanism provides the tier: a wrapper name, "job", or "pgroup". */
  mechanism: "job" | "bwrap" | "unshare" | "pgroup";
  /** Absolute argv prefix placed before the supervisor command. Empty when no wrapper is used. */
  wrapper: string[];
  /** True when the operator explicitly accepted the pgroup floor (MODE=process + LINUX_CONTAINMENT=pgroup). */
  explicitOptOut: boolean;
  /** Human-readable reason when a stronger tier was not available. */
  warning?: string;
}

export class ContainmentUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContainmentUnavailableError";
  }
}

export interface DetectContainmentOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** Absolute path of an executable on PATH, or null. Defaults to findExecutable. */
  find?: (name: string, env: NodeJS.ProcessEnv) => string | null;
  /** Runs argv with shell:false and reports whether it exited 0. Defaults to a spawnSync probe. */
  probe?: (argv: string[]) => boolean;
  /** win32 only: true when one Job Object can be created and closed. Defaults to the real koffi probe. */
  probeJob?: () => boolean;
  /** Bypass the per-process cache (tests). */
  fresh?: boolean;
  /**
   * Receives the downgrade warning once per real detection. Defaults to one stderr line, but only for a
   * detection against the live host (no injected platform/finder/probe), so unit tests stay quiet.
   */
  warn?: (message: string) => void;
}

export function isStrictSandbox(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = (env.EVOKORE_SANDBOX_STRICT || "").trim().toLowerCase();
  return value === "1" || value === "true";
}

/** The explicit, two-variable opt-out to the process-group floor. One variable alone never counts. */
export function isPgroupOptOut(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.EVOKORE_SANDBOX_MODE || "").trim().toLowerCase() === "process"
    && (env.EVOKORE_SANDBOX_LINUX_CONTAINMENT || "").trim().toLowerCase() === "pgroup";
}

/** Create and close one Job Object. The ci:local preflight and strict mode use this. */
export function probeWindowsJob(): boolean {
  try {
    // Lazy: POSIX hosts never load the win32 module's koffi path.
    const { createWindowsProcessJob } = require("../WindowsProcessSandbox") as typeof import("../WindowsProcessSandbox");
    createWindowsProcessJob().terminateAndClose();
    return true;
  } catch {
    return false;
  }
}

function defaultProbe(argv: string[]): boolean {
  const result = spawnSync(argv[0], argv.slice(1), { shell: false, stdio: "ignore", timeout: 5000, windowsHide: true });
  return !result.error && result.status === 0;
}

function defaultFind(name: string, env: NodeJS.ProcessEnv): string | null {
  return findExecutable(name, env);
}

/** argv prefixes. The payload command is appended by the caller. */
export function bwrapPrefix(bwrap: string): string[] {
  // Same filesystem view as the host (this tier contains processes, not files), fresh PID namespace.
  return [bwrap, "--unshare-pid", "--die-with-parent", "--new-session", "--bind", "/", "/", "--dev-bind", "/dev", "/dev", "--proc", "/proc", "--"];
}

export function unsharePrefix(unshare: string): string[] {
  return [unshare, "--user", "--map-root-user", "--pid", "--fork", "--kill-child", "--"];
}

let cached: { key: string; plan: ContainmentPlan } | undefined;

export function resetContainmentCache(): void {
  cached = undefined;
}

/**
 * Pick the strongest working tier. Throws ContainmentUnavailableError only under
 * EVOKORE_SANDBOX_STRICT=1 (without the explicit pgroup opt-out) when no real tier exists.
 */
export function detectContainmentTier(options: DetectContainmentOptions = {}): ContainmentPlan {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const strict = isStrictSandbox(env);
  const key = [platform, strict, env.EVOKORE_SANDBOX_MODE, env.EVOKORE_SANDBOX_LINUX_CONTAINMENT, env.PATH ?? env.Path].join("\u0000");
  const useCache = !options.fresh && !options.find && !options.probe && !options.probeJob && platform === process.platform && env === process.env;
  if (useCache && cached && cached.key === key) return cached.plan;

  const plan = detect(platform, env, strict, options);
  if (useCache) cached = { key, plan };
  // Once per detection: a cache hit returned above, so a steady-state run does not repeat the line.
  const live = platform === process.platform && env === process.env && !options.find && !options.probe && !options.probeJob;
  const warn = options.warn ?? (live ? (m: string) => { process.stderr.write(`[evokore-sandbox] ${m}\n`); } : undefined);
  if (plan.warning && warn) warn(plan.warning);
  return plan;
}

function detect(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, strict: boolean, options: DetectContainmentOptions): ContainmentPlan {
  if (platform === "win32") {
    // The job path is fail-closed by construction (runWindowsSandboxProcess never spawns uncontained).
    // Only strict mode proves the native dependency up front, so a missing koffi surfaces here.
    if (strict && !(options.probeJob ?? probeWindowsJob)()) {
      throw new ContainmentUnavailableError(
        "EVOKORE_SANDBOX_STRICT=1: the Windows Job Object sandbox is unavailable (koffi failed to create a job). Install the optional koffi dependency.",
      );
    }
    return { tier: "windows-job", mechanism: "job", wrapper: [], explicitOptOut: false };
  }

  const explicitOptOut = isPgroupOptOut(env);
  if (explicitOptOut) {
    return { tier: "pgroup", mechanism: "pgroup", wrapper: [], explicitOptOut: true };
  }

  const find = options.find ?? defaultFind;
  const probe = options.probe ?? defaultProbe;
  if (platform === "linux") {
    // `process.execPath -e 0` is the no-op: it always exists and needs nothing from the wrapper's mount view.
    const noop = [process.execPath, "-e", "0"];
    const bwrap = find("bwrap", env);
    if (bwrap) {
      const prefix = bwrapPrefix(bwrap);
      if (probe([...prefix, ...noop])) return { tier: "linux-pidns", mechanism: "bwrap", wrapper: prefix, explicitOptOut: false };
    }
    const unshare = find("unshare", env);
    if (unshare) {
      const prefix = unsharePrefix(unshare);
      if (probe([...prefix, ...noop])) return { tier: "linux-pidns", mechanism: "unshare", wrapper: prefix, explicitOptOut: false };
    }
  }

  const reason = platform === "linux"
    ? "no working PID-namespace wrapper (bwrap or unshare with user namespaces)"
    : `no PID-namespace tier on ${platform}`;
  if (strict) {
    throw new ContainmentUnavailableError(
      `EVOKORE_SANDBOX_STRICT=1: ${reason}. Install bubblewrap, enable unprivileged user namespaces, or opt out explicitly `
      + "with EVOKORE_SANDBOX_MODE=process and EVOKORE_SANDBOX_LINUX_CONTAINMENT=pgroup.",
    );
  }
  return {
    tier: "pgroup", mechanism: "pgroup", wrapper: [], explicitOptOut: false,
    warning: `${reason}; using a process group with owner-death cleanup. Set EVOKORE_SANDBOX_STRICT=1 to refuse instead.`,
  };
}
