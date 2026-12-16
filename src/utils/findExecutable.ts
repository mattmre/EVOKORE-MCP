import fs from "node:fs";
import path from "node:path";

/**
 * In-process PATH walk (PATHEXT on win32, X_OK on POSIX): no shell, no where/which.
 * Mirrors scripts/lib/portable-spawn.js; tests/integration/find-executable.test.ts runs one
 * table against both so the two cannot drift.
 */
export const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";

const DIRECT_EXTS = [".EXE", ".COM"];

export interface FindExecutableOptions {
  platform?: NodeJS.Platform;
  cwd?: string;
  /**
   * For callers that spawn the result WITHOUT a shell: on win32 only .exe/.com match (no .cmd/.bat
   * shims, no .js/.vbs/.py PATHEXT entries). POSIX is unchanged (X_OK is already direct).
   */
  direct?: boolean;
  /** Replaces the filesystem probe (for tests). */
  check?: (candidate: string) => boolean;
}

type Env = Record<string, string | undefined>;

function envValue(env: Env, name: string, platform: NodeJS.Platform): string | undefined {
  if (env[name] !== undefined) return env[name];
  if (platform !== "win32") return undefined;
  const key = Object.keys(env).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : env[key];
}

function defaultCheck(candidate: string, platform: NodeJS.Platform): boolean {
  try {
    if (!fs.statSync(candidate).isFile()) return false;
    if (platform !== "win32") fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Every match in PATH order (absolute), used to step over launcher stubs such as the WSL/Store bash. */
export function findAllExecutables(cmd: string, env: Env = process.env, opts: FindExecutableOptions = {}): string[] {
  return walk(cmd, env, opts, false);
}

/** Absolute path of the first match, or null. */
export function findExecutable(cmd: string, env: Env = process.env, opts: FindExecutableOptions = {}): string | null {
  return walk(cmd, env, opts, true)[0] ?? null;
}

function walk(cmd: string, env: Env, opts: FindExecutableOptions, firstOnly: boolean): string[] {
  const platform = opts.platform || process.platform;
  const win = platform === "win32";
  const P = win ? path.win32 : path.posix;
  const check = opts.check || ((candidate: string) => defaultCheck(candidate, platform));
  if (typeof cmd !== "string" || !cmd.trim()) return [];
  const name = win ? cmd.replace(/^"(.*)"$/, "$1") : cmd;
  let suffixes = [""];
  if (win) {
    const exts = String(envValue(env, "PATHEXT", platform) || DEFAULT_PATHEXT).split(";").map((ext) => ext.trim()).filter(Boolean);
    const own = P.extname(name).toUpperCase();
    if (opts.direct) {
      // Direct-spawn mode: only what CreateProcess runs without a shell (.exe/.com). A .cmd/.bat/.js/.vbs
      // match, even one PATHEXT lists, is not a candidate; an explicit .cmd/.bat name finds nothing.
      const direct = exts.filter((ext) => DIRECT_EXTS.includes(ext.toUpperCase()));
      suffixes = DIRECT_EXTS.includes(own) ? [""] : exts.some((ext) => ext.toUpperCase() === own) ? [] : direct.length ? direct : [".EXE", ".COM"];
    } else {
      // A bare "npx" file is a sh shim CreateProcess cannot run; only PATHEXT forms count.
      suffixes = exts.some((ext) => ext.toUpperCase() === own) ? [""] : exts;
    }
  }
  const hits: string[] = [];
  const probe = (base: string): boolean => {
    for (const suffix of suffixes) {
      const candidate = P.resolve(opts.cwd || process.cwd(), base + suffix);
      if (check(candidate)) { hits.push(candidate); if (firstOnly) return true; }
    }
    return false;
  };
  // A name with a directory part is checked directly, never searched on PATH.
  if (win ? /[\\/]/.test(name) : name.includes("/")) { probe(name); return hits; }
  const rawPath = envValue(env, "PATH", platform);
  if (!rawPath) return hits;
  for (const raw of String(rawPath).split(win ? ";" : ":")) {
    const dir = win ? raw.trim().replace(/^"(.*)"$/, "$1") : raw;
    if (!dir) continue;
    if (probe(P.join(dir, name)) && firstOnly) break;
  }
  return hits;
}

/**
 * Why a command was not found, for an operator-facing error. A raw ENOENT is not "absent":
 * for a path with a directory part the nearest existing ancestor decides whether the file is
 * simply missing or the parent is not a directory (Windows reports ENOENT for both).
 */
export function describeMissingCommand(cmd: string, env: Env = process.env, opts: FindExecutableOptions = {}): string {
  const platform = opts.platform || process.platform;
  const win = platform === "win32";
  const direct = win ? /[\\/]/.test(cmd) : cmd.includes("/");
  if (!direct) {
    const dirs = String(envValue(env, "PATH", platform) || "").split(win ? ";" : ":").filter(Boolean).length;
    return `Command '${cmd}' was not found on PATH (${dirs} director${dirs === 1 ? "y" : "ies"} searched). Install it or set an absolute path in the server config.`;
  }
  const P = win ? path.win32 : path.posix;
  const target = P.resolve(opts.cwd || process.cwd(), cmd);
  let cursor = P.dirname(target);
  for (;;) {
    let entry: fs.Stats | undefined;
    try { entry = fs.statSync(cursor); } catch { entry = undefined; }
    if (entry) {
      return entry.isDirectory()
        ? `Command '${target}' does not exist or is not executable.`
        : `Command '${target}' is unreachable: '${cursor}' is a file, not a directory.`;
    }
    const parent = P.dirname(cursor);
    if (parent === cursor) return `Command '${target}' is unreachable: no ancestor directory exists.`;
    cursor = parent;
  }
}
