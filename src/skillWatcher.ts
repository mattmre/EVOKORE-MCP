import fs from "fs";
import path from "path";
import { BIGINT, fileKey } from "./fileIdentity";

/**
 * Debounced change watcher for the SKILLS tree (M-06). The OS mechanism differs, so the strategy does too:
 *  - win32 / darwin: ONE native `fs.watch(root, { recursive: true })` (ReadDirectoryChangesW / FSEvents, no per-directory cost).
 *  - everything else (Linux, BSDs): one NON-recursive `fs.watch` per directory, managed here. Node's own Linux
 *    "recursive" is the same thing emulated (Node >= 19.1; it throws ERR_FEATURE_UNAVAILABLE_ON_PLATFORM before) but it
 *    walks node_modules / .git / vendored upstreams and follows no skip rule, so one big SKILLS checkout burns inotify
 *    watches fast. Here the watch set follows the indexer's rules: `skipDirs`, `maxDepth`, symlinks never followed.
 *    A directory created after start is picked up on the event that announces it (the debounced refresh then rescans
 *    the whole tree, so files written before its watcher attached are still indexed); a removed one is dropped.
 * A native-recursive start that throws ERR_FEATURE_UNAVAILABLE_ON_PLATFORM falls back to per-directory.
 *
 * Failure policy: a watcher 'error' (ENOSPC = the Linux fs.inotify.max_user_watches limit, EMFILE, EPERM, ...) NEVER
 * crashes the process and is never retried in a loop. The watcher closes everything, logs once, sets `degraded`, and
 * automatic refresh is OFF until the operator calls `refresh_skills` (the manual path is unaffected). A watched
 * directory that merely vanished (ENOENT) is dropped, not a failure; the ROOT vanishing (a failed root watch, or a rename
 * event with the root gone) degrades the same way, since no OS error event announces a deleted root.
 * `close()` also cancels a pending debounce. Operator note (ENOSPC, refresh_skills): docs/USAGE.md, "Skill hot-reload".
 * `strategy`, `watch`, `debounceMs` and `log` are injectable so every branch runs on every host.
 */
export type WatchStrategy = "native-recursive" | "per-directory";
export type WatchFn = (dir: string, options: { recursive: boolean }, listener: (event: string, name: string | Buffer | null) => void) => Pick<fs.FSWatcher, "close" | "on">;

export function defaultWatchStrategy(platform: NodeJS.Platform = process.platform): WatchStrategy {
  return platform === "win32" || platform === "darwin" ? "native-recursive" : "per-directory";
}

export interface SkillWatcherOptions {
  strategy?: WatchStrategy;
  debounceMs?: number;
  /** Directory names never watched and whose events never trigger a refresh (the indexer's SKIP_DIRS). */
  skipDirs?: ReadonlySet<string>;
  /** Deepest directory (root = 0) the per-directory strategy watches. */
  maxDepth?: number;
  log?: (message: string) => void;
  watch?: WatchFn;
  /** Called once if the watcher gives up (error event or failed start). */
  onDegraded?: (err: Error) => void;
}
export interface SkillWatcher {
  readonly strategy: WatchStrategy;
  /** True once a watcher error turned automatic refresh off. */
  readonly degraded: boolean;
  /** Live OS watch handles (1 for native-recursive). */
  readonly watchedDirs: number;
  close(): void;
}

const codeOf = (err: unknown): string => String((err as NodeJS.ErrnoException | undefined)?.code ?? "UNKNOWN");
const isGone = (err: unknown): boolean => { const c = codeOf(err); return c === "ENOENT" || c === "ENOTDIR"; };

export function startSkillWatcher(root: string, onChange: () => void, o: SkillWatcherOptions = {}): SkillWatcher {
  let strategy = o.strategy ?? defaultWatchStrategy();
  const debounceMs = o.debounceMs ?? 1000, skip = o.skipDirs ?? new Set<string>(), maxDepth = o.maxDepth ?? Infinity;
  const log = o.log ?? ((m: string) => console.error(m));
  const watch: WatchFn = o.watch ?? ((d, opts, l) => fs.watch(d, opts, l));
  const handles = new Map<string, Pick<fs.FSWatcher, "close" | "on">>();
  const identities = new Map<string, string>();
  let timer: NodeJS.Timeout | null = null, closed = false, degraded = false;

  const cancel = (): void => { if (timer) { clearTimeout(timer); timer = null; } };
  const closeHandle = (key: string): void => { try { handles.get(key)?.close(); } catch { /* already closed */ } handles.delete(key); identities.delete(key); };
  const closeAll = (): void => { for (const key of [...handles.keys()]) closeHandle(key); };
  const schedule = (): void => {
    if (closed || degraded) return;
    cancel();
    timer = setTimeout(() => { timer = null; if (!closed && !degraded) onChange(); }, debounceMs);
  };
  const degrade = (err: unknown, what: string): void => {
    if (closed || degraded) return;
    degraded = true; cancel(); closeAll();
    const code = codeOf(err);
    log(`[EVOKORE] Skill watcher: ${what} failed (${code}: ${(err as Error | undefined)?.message ?? err}); automatic refresh is OFF, call refresh_skills after editing skills.`
      + (code === "ENOSPC" ? " ENOSPC is the Linux inotify limit: raise fs.inotify.max_user_watches (sysctl) and restart to re-enable." : ""));
    o.onDegraded?.(err instanceof Error ? err : new Error(String(err)));
  };
  const skipped = (rel: string): boolean => rel.split(/[\\/]/).some((seg) => skip.has(seg));
  const dropTree = (dir: string): void => { for (const key of [...handles.keys()]) if (key === dir || key.startsWith(dir + path.sep)) closeHandle(key); };
  const levelOf = (dir: string): number => { const rel = path.relative(root, dir); return rel ? rel.split(path.sep).length : 0; };

  const addTree = (dir: string): void => {
    if (closed || degraded || levelOf(dir) > maxDepth) return;
    let identity: fs.BigIntStats;
    try {
      identity = fs.lstatSync(dir, BIGINT);
      if (!identity.isDirectory()) throw Object.assign(new Error(`${dir} is not a directory`), { code: "ENOTDIR" });
    } catch (err) {
      dropTree(dir);
      if (dir === root || !isGone(err)) degrade(err, `watching ${dir}`);
      return;
    }
    const identityKey = fileKey(identity);
    if (handles.has(dir)) {
      if (identities.get(dir) === identityKey) return;
      // A Linux watch follows the moved inode, so a replacement invalidates its entire watched subtree.
      dropTree(dir);
    }
    let h: Pick<fs.FSWatcher, "close" | "on">;
    try { h = watch(dir, { recursive: false }, (event, name) => { if (handles.get(dir) === h) onDirEvent(dir, event, name == null ? "" : String(name)); }); }
    // A subdirectory that vanished mid-walk is dropped; the ROOT vanishing means nothing at all is watched, so say so.
    catch (err) { if (dir === root || !isGone(err)) degrade(err, `watching ${dir}`); return; }
    h.on("error", (err: Error) => { if (handles.get(dir) !== h) return; if (isGone(err) || !fs.existsSync(dir)) { dropTree(dir); schedule(); } else degrade(err, `watcher on ${dir}`); });
    handles.set(dir, h);
    identities.set(dir, identityKey);
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    // Dirent.isDirectory() is false for a symlink: links are never followed, like the indexer.
    for (const e of entries) if (e.isDirectory() && !skip.has(e.name)) addTree(path.join(dir, e.name));
  };
  // The watched ROOT deleted (and maybe recreated) leaves a dead OS handle with no 'error' event on either strategy:
  // a rename event plus a missing root is the only signal, so degrade (logged, refresh_skills hint) instead of going silent.
  const rootGone = (event: string): boolean => {
    if (event !== "rename" || fs.existsSync(root)) return false;
    degrade(Object.assign(new Error(`skills root ${root} was removed`), { code: "ENOENT" }), "watching the skills root");
    return true;
  };
  const onDirEvent = (dir: string, event: string, name: string): void => {
    if (rootGone(event)) return;
    if (name && skip.has(name)) return;
    schedule();
    if (event === "rename") addTree(dir);
    if (!name || closed || degraded || !handles.has(dir)) return;
    const full = path.join(dir, name);
    let isDir = false;
    try { isDir = fs.lstatSync(full).isDirectory(); } catch { dropTree(full); return; }
    if (isDir) addTree(full); else dropTree(full);
  };

  const startNative = (): void => {
    const h = watch(root, { recursive: true }, (event, name) => { if (rootGone(event)) return; if (name != null && skipped(String(name))) return; schedule(); });
    h.on("error", (err: Error) => degrade(err, "recursive watcher"));
    handles.set(root, h);
  };

  try {
    if (strategy === "native-recursive") {
      try { startNative(); }
      catch (err) {
        if (codeOf(err) !== "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM") throw err;
        strategy = "per-directory"; addTree(root);
      }
    } else addTree(root);
  } catch (err) { degrade(err, "start"); }

  return {
    get strategy() { return strategy; },
    get degraded() { return degraded; },
    get watchedDirs() { return handles.size; },
    close(): void { closed = true; cancel(); closeAll(); },
  };
}
