import fs from "node:fs";
import { assertPrivate, ensurePrivate } from "../privateStorage";

/**
 * Create/protect fresh state; verify existing populated state without changing ACLs. One design on both OSes
 * (src/privateStorage.ts): POSIX owner-only mode bits, win32 a protected DACL of exactly the current user, SYSTEM and
 * Administrators applied and read by SID with icacls (no PowerShell, no name-based parsing).
 */
export function privateDirectory(directory: string): void {
  let created = false;
  try { fs.mkdirSync(directory, { mode: 0o700 }); created = true; }
  catch (error: any) { if (error.code !== "EEXIST") throw error; }
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Factory private state is not a regular directory");
  try {
    if (created) ensurePrivate(directory); // win32: the mode above is ignored, so protect the directory we just made
    assertPrivate(directory);
  } catch (error: any) {
    throw new Error(created ? "Factory state privacy is not established" : "Existing factory private state privacy verification failed", { cause: error });
  }
}
