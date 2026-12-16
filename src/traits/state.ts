import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { resolveEvokoreHome } from "../evokoreHome";
import { privateDirectory } from "../factory/privateState";
import { mkdirPrivateSync } from "../privateStorage";
import { acquireSessionFileLock } from "../sessionFileLock";
import { unlinkRetrySync } from "../atomicReplace";
import { BIGINT, sameFileId } from "../fileIdentity";
import type { TraitCallerContext } from "./contracts";
import { canonical, hash, text, uuid } from "./validation";

export interface Admission { owner: string; configPath: string; configBytes?: Buffer; enabledHooks: string[]; }
export function admission(context: TraitCallerContext): Admission {
  if (!context || !["http", "stdio"].includes(context.transport)) throw new Error("Invalid trait caller transport");
  const configPath = process.env.EVOKORE_MCP_CONFIG_PATH || path.resolve(__dirname, "../../mcp.config.json");
  let configBytes: Buffer | undefined, config: any = {};
  try {
    configBytes = fs.readFileSync(configPath);
    if (configBytes.length > 1024 * 1024) throw new Error("Invalid trait operator configuration size");
    config = JSON.parse(configBytes.toString("utf8"));
  } catch (error: any) { if (error.code !== "ENOENT") throw new Error("Invalid trait operator configuration"); }
  let owner: string;
  if (context.transport === "http") {
    if (typeof context.owner !== "string" || !context.owner.trim()) throw new Error("Trait authenticated owner required");
    owner = text(context.owner, 256);
  } else if (config.factory?.operatorPrincipal !== undefined) {
    owner = text(config.factory.operatorPrincipal, 256);
  } else {
    // Native OS account data is the fallback. Neither tool args nor stdio context.owner participates.
    const user = os.userInfo();
    owner = text("local:" + os.hostname() + ":" + user.username + ":" + user.uid + ":" + hash(user.homedir).slice(0, 16), 256);
  }
  if (/[\u0000-\u001f\u007f]/.test(owner)) throw new Error("Invalid trait owner");
  const enabledHooks = config.traits?.enabledHooks ?? [];
  if (!Array.isArray(enabledHooks) || enabledHooks.length > 32 || enabledHooks.some((item: unknown) => typeof item !== "string" || !item.trim() || item.length > 512)
    || new Set(enabledHooks).size !== enabledHooks.length) throw new Error("Invalid trait trusted hook configuration");
  return { owner, configPath, configBytes, enabledHooks };
}
export function currentAdmission(snapshot: Admission): void {
  let live: Buffer | undefined;
  try { live = fs.readFileSync(snapshot.configPath); } catch (error: any) { if (error.code !== "ENOENT") throw error; }
  if (snapshot.configBytes ? !live?.equals(snapshot.configBytes) : live !== undefined) throw new Error("Trait operator configuration changed; retry");
}
export type TraitRecordKind = "selection" | "assessment" | "usage" | "plan" | "decision" | "revision" | "evaluation";
export class TraitState {
  readonly directory: string;
  private readonly base: string;
  constructor(readonly owner: string) {
    this.base = path.join(resolveEvokoreHome(), "traits");
    this.directory = path.join(this.base, hash(owner));
  }
  exists(): boolean { return fs.existsSync(this.directory); }
  verify(create: boolean): boolean {
    if (!create && !this.exists()) return false;
    if (create) mkdirPrivateSync(resolveEvokoreHome());
    if (!create && !fs.existsSync(this.base)) return false;
    privateDirectory(this.base); privateDirectory(this.directory);
    return true;
  }
  async locked<T>(admitted: Admission, callback: () => T | Promise<T>): Promise<T> {
    this.verify(true);
    const release = await acquireSessionFileLock(path.join(this.directory, ".lock"));
    try { currentAdmission(admitted); return await callback(); } finally { await release(); }
  }
  read(kind: TraitRecordKind, id: string): any {
    uuid(id);
    const file = path.join(this.directory, kind + "-" + id + ".json");
    let fd: number | undefined;
    try {
      // bigint stats throughout: a Number ino is lossy above 2^53 on NTFS (see src/fileIdentity.ts); nlink/size are bigint here too.
      const live = fs.lstatSync(file, BIGINT);
      // nlink must be 1, except for links that are provably our own unremoved publish temporaries in this private directory
      // (write() could not unlink one on win32). Any other extra link, including one named like a temp in another directory, is foreign.
      if (!live.isFile() || live.isSymbolicLink() || (live.nlink !== 1n && live.nlink !== 1n + BigInt(this.leftoverLinks(live))) || live.size > 262144n) throw new Error("Invalid trait retained file identity");
      fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
      const opened = fs.fstatSync(fd, BIGINT);
      if (!sameFileId(opened, live) || opened.size !== live.size) throw new Error("Invalid trait retained file changed");
      const bytes = fs.readFileSync(fd), after = fs.fstatSync(fd, BIGINT), current = fs.lstatSync(file, BIGINT);
      if (!Buffer.from(bytes.toString("utf8")).equals(bytes) || after.size !== opened.size || after.ctimeMs !== opened.ctimeMs || after.mtimeMs !== opened.mtimeMs
        || current.isSymbolicLink() || !sameFileId(current, opened)) throw new Error("Invalid trait retained file changed");
      const result = JSON.parse(bytes.toString("utf8"));
      if (bytes.toString("utf8") !== canonical(result) + "\n" || result.owner !== this.owner || result.id !== id || result.version !== 1)
        throw new Error("Invalid trait retained record identity");
      return result;
    } catch (error: any) {
      if (error.code === "ENOENT") throw new Error("Trait private record not found");
      throw new Error("Invalid trait retained record");
    } finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  ids(kind: "assessment" | "usage"): string[] {
    if (!this.exists()) return [];
    const files = fs.readdirSync(this.directory);
    if (files.length > 10000) throw new Error("Invalid trait retained inventory limit");
    const prefix = kind + "-", ids: string[] = [];
    for (const name of files) {
      if (!name.startsWith(prefix)) continue;
      if (!name.endsWith(".json")) throw new Error("Invalid trait retained filename");
      ids.push(uuid(name.slice(prefix.length, -5)));
    }
    return ids.sort();
  }
  write(kind: TraitRecordKind, value: any): void {
    const id = uuid(value.id), destination = path.join(this.directory, kind + "-" + id + ".json");
    if (fs.existsSync(destination)) throw new Error("Trait immutable record already exists");
    const temporary = path.join(this.directory, ".tmp-" + randomUUID()), bytes = Buffer.from(canonical(value) + "\n");
    if (bytes.length > 262144) throw new Error("Invalid trait retained record size");
    let fd: number | undefined;
    try {
      fd = fs.openSync(temporary, "wx", 0o600); fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
      // Hard-link publication fails rather than replacing an existing immutable record.
      // INTENTIONALLY NOT atomicReplace (src/atomicReplace.ts): that primitive replaces an existing destination, which is
      // exactly what an immutable record must never allow. fs.linkSync is create-if-absent on both OSes (EEXIST, also
      // when a racing writer published first), and the existsSync above only gives the friendlier message. Do not "unify"
      // this site with the rename-based writers; it is the one deliberate exception to the shared publish path.
      fs.linkSync(temporary, destination);
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
      // Best effort with the shared win32 retry (AV/indexer holds). It must never throw from here: after a successful link the
      // record is already published (a throw would report a failed write for a stored record and mask any earlier error). A
      // temp that survives is a harmless extra link of the record; read() accepts exactly those (see leftoverLinks).
      try { if (fs.existsSync(temporary)) unlinkRetrySync(temporary); }
      catch (error: any) { process.stderr.write("Trait record temporary link could not be removed (" + String(error?.code ?? "error") + "); it is tolerated by the reader\n"); }
    }
  }
  /** Count the `.tmp-<uuid>` names in this private directory that are hard links of the very same file as `live`. */
  private leftoverLinks(live: fs.BigIntStats): number {
    let count = 0;
    for (const name of fs.readdirSync(this.directory)) {
      if (!/^\.tmp-[0-9a-f-]{36}$/.test(name)) continue;
      try {
        const other = fs.lstatSync(path.join(this.directory, name), BIGINT);
        if (other.isFile() && !other.isSymbolicLink() && sameFileId(other, live)) count++;
      } catch { /* raced away */ }
    }
    return count;
  }
}
