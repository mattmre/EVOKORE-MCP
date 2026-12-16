import fs from "node:fs";
import path from "node:path";

/**
 * Distinguish an absent state file from an unavailable filesystem path.
 * Windows can report ENOENT for a child beneath a regular file. Callers
 * must not interpret that condition as empty state. This read-only walk
 * stops at the first existing ancestor or the filesystem root.
 */
export function isLegitimatelyMissingStateFile(file: string): boolean {
  let cursor = path.resolve(file);
  let missing = false;
  for (;;) {
    let entry: fs.Stats;
    try {
      entry = fs.lstatSync(cursor);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") return false;
      const parent = path.dirname(cursor);
      if (parent === cursor) return false;
      cursor = parent;
      missing = true;
      continue;
    }

    // An existing target, including a dangling symlink, is not absent.
    if (!missing) return false;
    if (entry.isDirectory()) return true;
    if (!entry.isSymbolicLink()) return false;
    try {
      return fs.statSync(cursor).isDirectory();
    } catch {
      return false;
    }
  }
}
