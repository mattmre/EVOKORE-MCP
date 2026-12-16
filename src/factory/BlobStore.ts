import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { acquireSessionFileLock } from "../sessionFileLock";
import { privateDirectory } from "./privateState";
import { atomicReplaceSync } from "../atomicReplace";
import { BIGINT, sameFileId } from "../fileIdentity";

export const blobDigest = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
export class BlobStore {
  private directory: string;
  constructor(ownerDirectory: string, create: boolean) {
    this.directory = path.join(ownerDirectory, "blobs");
    if (!create && !fs.existsSync(this.directory)) throw new Error("Factory retained blob unavailable");
    privateDirectory(this.directory);
  }
  read(id: string): Buffer {
    if (!/^[0-9a-f]{64}$/.test(id)) throw new Error("Invalid blob identity");
    const file = path.join(this.directory, id);
    // bigint stats: identity must not go through a lossy Number ino (src/fileIdentity.ts); nlink/mode/size are bigint here too.
    const named = fs.lstatSync(file, BIGINT);
    if (!named.isFile() || named.isSymbolicLink() || named.nlink !== 1n || (named.mode & 0o222n) !== 0n
      || named.size > 4194304n) throw new Error("Factory retained blob is not immutable regular data");
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const before = fs.fstatSync(fd, BIGINT);
      if (!before.isFile() || !sameFileId(before, named) || before.nlink !== 1n || (before.mode & 0o222n) !== 0n) throw new Error("Factory retained blob descriptor identity mismatch");
      const bytes = fs.readFileSync(fd), after = fs.fstatSync(fd, BIGINT), endName = fs.lstatSync(file, BIGINT);
      if (!sameFileId(before, named) || before.nlink !== 1n
        || !sameFileId(after, before) || after.size !== before.size || after.nlink !== 1n || (after.mode & 0o222n) !== 0n
        || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs
        || !sameFileId(endName, after) || blobDigest(bytes) !== id)
        throw new Error("Factory retained blob changed or digest mismatched");
      return bytes;
    } finally { fs.closeSync(fd); }
  }
  async put(bytes: Buffer): Promise<string> {
    if (bytes.length > 4 * 1024 * 1024) throw new Error("Factory retained blob exceeds capacity");
    const id = blobDigest(bytes), file = path.join(this.directory, id);
    const release = await acquireSessionFileLock(file + ".lock");
    try {
      if (fs.existsSync(file)) { if (!this.read(id).equals(bytes)) throw new Error("Factory retained blob collision"); return id; }
      // Only the uniquely named pending file is made immutable (finalMode 0o400, fsynced) before publication; a crash
      // after rename must leave a valid reusable digest object. Publication occurs under the permanent digest lock.
      // Failed/orphan pending bytes are retained (keepTmp), never automatically removed or overwritten.
      atomicReplaceSync(file, bytes, { mode: 0o600, finalMode: 0o400, fsync: true, keepTmp: true,
        tmpPath: path.join(this.directory, "." + randomUUID() + ".pending") });
      return id;
    } finally { await release(); }
  }
}
