import fsSync from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

/**
 * Optional second kill path (S4-1): a delegated cgroup v2 subtree this process may write to.
 * Writing "1" to cgroup.kill (Linux >= 5.14) kills every process in the scope in one step,
 * including processes that left the process group and the PID namespace's wrapper.
 *
 * Most hosts do not delegate a writable cgroup to an unprivileged user, so this returns null there
 * and the PID-namespace / process-group tiers stay authoritative. It is never a reason to run
 * uncontained, only an extra kill.
 *
 * Known limits (disclosed, not hidden): (1) add() runs after spawn, so the wrapper or supervisor can fork
 * before it is moved into the scope; such an early child stays outside it and is covered only by the
 * namespace / process-group tiers. Closing the race needs the supervisor to self-join before it execs the
 * payload (an inherited fd or path), which is not done. (2) A failed add() is swallowed by the caller.
 * (3) cgroup.kill itself has only been exercised through the injected filesystem, never against a live
 * delegated cgroup (WSL2 delegates none); treat it as unverified until a systemd-user host runs it.
 */
export interface CgroupScope {
  path: string;
  /** Move a pid into the scope. Processes it forks afterwards inherit the scope. */
  add(pid: number): void;
  /** Kill everything in the scope (cgroup.kill) and remove the scope. Safe to call twice. */
  killAndRemove(): void;
}

export interface CgroupFs {
  readFileSync(file: string, encoding: "utf8"): string;
  mkdirSync(dir: string): void;
  writeFileSync(file: string, data: string): void;
  rmdirSync(dir: string): void;
  existsSync(file: string): boolean;
  accessWritable(dir: string): boolean;
}

export const realCgroupFs: CgroupFs = {
  readFileSync: (file, encoding) => fsSync.readFileSync(file, encoding),
  mkdirSync: (dir) => { fsSync.mkdirSync(dir); },
  writeFileSync: (file, data) => { fsSync.writeFileSync(file, data); },
  rmdirSync: (dir) => { fsSync.rmdirSync(dir); },
  existsSync: (file) => fsSync.existsSync(file),
  accessWritable: (dir) => { try { fsSync.accessSync(dir, fsSync.constants.W_OK); return true; } catch { return false; } },
};

/** The unified-hierarchy path of this process from /proc/self/cgroup ("0::/some/path"), or null. */
export function parseOwnCgroup(procSelfCgroup: string): string | null {
  for (const line of procSelfCgroup.split("\n")) {
    if (line.startsWith("0::")) {
      const rel = line.slice(3).trim();
      return rel.startsWith("/") ? rel : `/${rel}`;
    }
  }
  return null;
}

export function openCgroupScope(options: {
  platform?: NodeJS.Platform;
  root?: string;
  fs?: CgroupFs;
} = {}): CgroupScope | null {
  const platform = options.platform ?? process.platform;
  if (platform !== "linux") return null;
  const root = options.root ?? "/sys/fs/cgroup";
  const fs = options.fs ?? realCgroupFs;
  try {
    const own = parseOwnCgroup(fs.readFileSync("/proc/self/cgroup", "utf8"));
    if (!own) return null;
    const parent = path.posix.join(root, own);
    // The delegated subtree must be writable and the kernel must expose cgroup.kill.
    if (!fs.accessWritable(parent) || !fs.existsSync(path.posix.join(parent, "cgroup.procs"))) return null;
    const scope = path.posix.join(parent, `evokore-sbx-${crypto.randomBytes(6).toString("hex")}`);
    fs.mkdirSync(scope);
    if (!fs.existsSync(path.posix.join(scope, "cgroup.kill"))) {
      try { fs.rmdirSync(scope); } catch { /* best effort */ }
      return null;
    }
    let removed = false;
    return {
      path: scope,
      add(pid) { fs.writeFileSync(path.posix.join(scope, "cgroup.procs"), String(pid)); },
      killAndRemove() {
        if (removed) return;
        removed = true;
        try { fs.writeFileSync(path.posix.join(scope, "cgroup.kill"), "1"); } catch { /* already empty or gone */ }
        // Reaping after cgroup.kill is asynchronous and rmdir fails (EBUSY) until the scope is empty, so a tight
        // retry loop can finish first and leak the evokore-sbx-* directory. Try once now, then back off on timers
        // (10..640ms, ~1.3s total) so the owner is never blocked; the timers are ref'd so a short-lived process
        // still removes its scope before exiting.
        try { fs.rmdirSync(scope); return; } catch { /* still draining */ }
        let delay = 10;
        const retry = () => {
          try { fs.rmdirSync(scope); return; } catch { /* still draining */ }
          if (delay <= 640) { const wait = delay; delay *= 2; setTimeout(retry, wait); }
        };
        setTimeout(retry, delay);
        delay *= 2;
      },
    };
  } catch {
    return null;
  }
}
