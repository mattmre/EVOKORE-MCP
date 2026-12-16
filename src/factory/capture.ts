import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { BIGINT, fileKey } from "../fileIdentity";

type Meta = { identity: string; size: number; stamp: string; directory: boolean; finalPath?: string };
type Held = { meta: Meta; inspect: () => Meta; read: () => Buffer; close: () => void; native: any };
export type CapturedFile = { path: string; bytes: Buffer; sha256: string; identity: string; stamp: string };
export type Capture = { rootIdentity: string; rootPath: string; files: CapturedFile[] };
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const fail = (message: string): never => { throw new Error("Factory capture refused: " + message); };
function components(value: string): string[] {
  if (typeof value !== "string" || !value || value.length > 4096 || /[\0-\x1f:]/.test(value)
    || path.posix.isAbsolute(value) || path.win32.isAbsolute(value)) fail("invalid relative path");
  const parts = value.split(/[\\/]/);
  if (parts.some(part => !part || part === "." || part === ".." || /[. ]$/.test(part)
    || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))) fail("path alias or traversal");
  return parts;
}
let windows: any;
function winApi(): any {
  if (windows) return windows;
  const koffi = require("koffi") as typeof import("koffi");
  const kernel = koffi.load("kernel32.dll"), nt = koffi.load("ntdll.dll");
  const unicode = koffi.struct({ Length: "uint16_t", MaximumLength: "uint16_t", Buffer: "void *" });
  const attributes = koffi.struct({ Length: "uint32_t", RootDirectory: "void *", ObjectName: "void *",
    Attributes: "uint32_t", SecurityDescriptor: "void *", SecurityQualityOfService: "void *" });
  const api = {
    koffi, unicode, attributes,
    create: kernel.func("void * __stdcall CreateFileW(const char16_t *name, uint32_t access, uint32_t share, void *security, uint32_t disposition, uint32_t flags, void *templateFile)"),
    relative: nt.func("int32_t __stdcall NtCreateFile(_Out_ void **file, uint32_t access, const void *attributes, void *status, const void *allocationSize, uint32_t fileAttributes, uint32_t share, uint32_t disposition, uint32_t options, void *ea, uint32_t eaLength)"),
    close: kernel.func("int __stdcall CloseHandle(void *file)"),
    info: kernel.func("int __stdcall GetFileInformationByHandleEx(void *file, int informationClass, void *buffer, uint32_t length)"),
    final: kernel.func("uint32_t __stdcall GetFinalPathNameByHandleW(void *file, void *buffer, uint32_t characters, uint32_t flags)"),
    type: kernel.func("uint32_t __stdcall GetFileType(void *file)"),
    read: kernel.func("int __stdcall ReadFile(void *file, void *buffer, uint32_t bytes, void *read, void *overlapped)"),
    lastError: kernel.func("uint32_t __stdcall GetLastError()"),
    volume: kernel.func("int __stdcall GetVolumeInformationW(const char16_t *root, void *name, uint32_t nameSize, void *serial, void *maxComponent, void *flags, void *fileSystem, uint32_t fileSystemSize)"),
  };
  windows = api; return api;
}
function winHeld(handle: any): Held {
  const api = winApi();
  const query = (kind: number, size: number): Buffer => {
    const bytes = Buffer.alloc(size);
    if (!api.info(handle, kind, bytes, size)) fail("native metadata unavailable (" + api.lastError() + ")");
    return bytes;
  };
  const inspect = (): Meta => {
    if (api.type(handle) !== 1) fail("not a regular disk object");
    const tag = query(9, 8), flags = tag.readUInt32LE(0);
    if (flags & (0x400 | 0x1000 | 0x40000 | 0x400000)) fail("reparse/cloud/offline object");
    const standard = query(1, 24), id = query(18, 24), basic = query(0, 40);
    const directory = standard[21] !== 0, size = Number(standard.readBigInt64LE(8));
    if (standard[20] || (!directory && standard.readUInt32LE(16) !== 1)) fail("deleted or hardlinked object");
    const finalBuffer = Buffer.alloc(32768);
    const count = api.final(handle, finalBuffer, 16384, 1);
    if (!count || count >= 16384) fail("physical descriptor path unavailable");
    const identity = "win32:" + id.readBigUInt64LE(0).toString() + ":" + id.subarray(8, 24).toString("hex");
    return { identity, size, directory, finalPath: finalBuffer.subarray(0, count * 2).toString("utf16le"),
      stamp: identity + ":" + size + ":" + basic.readBigInt64LE(16) + ":" + basic.readBigInt64LE(24) + ":" + flags };
  };
  try {
    const meta = inspect();
    return { meta, native: handle, inspect, close: () => { if (!api.close(handle)) fail("native handle close failed"); },
      read: () => {
        const bytes = Buffer.alloc(meta.size), count = Buffer.alloc(4);
        if (!api.read(handle, bytes, bytes.length, count, null) || count.readUInt32LE(0) !== bytes.length) fail("short or failed descriptor read");
        return bytes;
      } };
  } catch (error) { api.close(handle); throw error; }
}
// Ancestors are only traversed (every child is opened RootDirectory-relative), so directories are opened with
// SYNCHRONIZE|FILE_READ_ATTRIBUTES|FILE_TRAVERSE and need no list/read right: a traverse-only ancestor such as the default
// C:\WINDOWS\TEMP (Users: create/write/traverse, no list) captures like a listable one. Files keep READ_DATA.
const WIN_DIRECTORY_ACCESS = 0x1000a0, WIN_FILE_ACCESS = 0x100081;
function winRoot(drive: string): Held {
  const api = winApi(), fsName = Buffer.alloc(64);
  if (!api.volume(drive, null, 0, null, null, null, fsName, 32)
    || fsName.toString("utf16le").replace(/\0.*$/, "") !== "NTFS") fail("only local NTFS capture is qualified");
  const handle = api.create(drive, WIN_DIRECTORY_ACCESS, 1, null, 3, 0x02000000 | 0x00200000, null);
  const address = handle ? api.koffi.address(handle) : 0n;
  if (!handle || address === 0xffffffffffffffffn || address === 0xffffffffn) fail("root handle unavailable (" + api.lastError() + ")");
  return winHeld(handle);
}
function winChild(parent: Held, name: string, directory: boolean): Held {
  const api = winApi(), text = Buffer.from(name + "\0", "utf16le");
  const unicode = Buffer.alloc(api.koffi.sizeof(api.unicode));
  api.koffi.encode(unicode, api.unicode, { Length: text.length - 2, MaximumLength: text.length, Buffer: text });
  const attrs = Buffer.alloc(api.koffi.sizeof(api.attributes));
  // RootDirectory anchors each single component to a held directory. Require
  // OBJ_DONT_REPARSE; unsupported kernels/filesystems fail, never downgrade.
  api.koffi.encode(attrs, api.attributes, { Length: attrs.length, RootDirectory: parent.native,
    ObjectName: unicode, Attributes: 0x40 | 0x1000, SecurityDescriptor: null, SecurityQualityOfService: null });
  const output = [null], io = Buffer.alloc(16);
  const status = api.relative(output, directory ? WIN_DIRECTORY_ACCESS : WIN_FILE_ACCESS, attrs, io, null, 0, 1, 1,
    0x00200000 | 0x20 | (directory ? 1 : 0x40), null, 0);
  // Keep both pointed-to buffers alive through the native call.
  void text; void unicode;
  if (status < 0 || !output[0]) fail("relative native open failed (NTSTATUS " + (status >>> 0).toString(16) + ")");
  const result = winHeld(output[0]);
  if (result.meta.directory !== directory) { result.close(); fail("unexpected object type"); }
  return result;
}
let openAt: any;
// Linux pins directories with O_PATH (search permission only, no read/list right): the POSIX twin of the win32 traverse-only
// open above. fstat and openat work on an O_PATH descriptor. Other POSIX systems have no O_PATH and keep O_RDONLY.
const O_PATH = 0o10000000;
const posixDirectoryFlags = (): number => fs.constants.O_NOFOLLOW | fs.constants.O_DIRECTORY | (process.platform === "linux" ? O_PATH : fs.constants.O_RDONLY);
function posixChild(parent: Held, name: string, directory: boolean): Held {
  if (!openAt) {
    const koffi = require("koffi") as typeof import("koffi");
    const lib = koffi.load(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : null);
    openAt = lib.func("int openat(int directory, const char *name, int flags, uint32_t mode)");
  }
  const fd = openAt(parent.native, name, directory ? posixDirectoryFlags() : fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK, 0);
  if (fd < 0) fail("relative no-follow open failed");
  const result = posixHeld(fd);
  if (result.meta.directory !== directory) { result.close(); fail("unexpected object type"); }
  return result;
}
function posixHeld(fd: number): Held {
  const inspect = (): Meta => {
    const st = fs.fstatSync(fd, BIGINT);
    if ((!st.isDirectory() && !st.isFile()) || (st.isFile() && st.nlink !== 1n)) fail("not a single-link regular object");
    const identity = process.platform + ":" + fileKey(st);
    return { identity, directory: st.isDirectory(), size: Number(st.size),
      stamp: identity + ":" + st.size + ":" + st.mtimeNs + ":" + st.ctimeNs + ":" + st.mode };
  };
  try {
    const meta = inspect();
    return { native: fd, meta, inspect, close: () => fs.closeSync(fd), read: () => {
      const bytes = Buffer.alloc(meta.size); let offset = 0;
      while (offset < bytes.length) { const n = fs.readSync(fd, bytes, offset, bytes.length - offset, offset); if (!n) fail("short descriptor read"); offset += n; }
      return bytes;
    } };
  } catch (error) { fs.closeSync(fd); throw error; }
}

/** Pin every ancestor/root/leaf; read only the held file objects, not reopened names. */
export function captureFiles(root: string, requested: string[], maxBytes = 4 * 1024 * 1024, forbiddenPrefixes: string[] = [], maxTotalBytes = 16 * 1024 * 1024): Capture {
  if (!path.isAbsolute(root) || !Array.isArray(requested) || requested.length > 129) fail("invalid capture scope");
  if (!["win32", "linux", "darwin"].includes(process.platform)) fail("platform unsupported");
  const wanted = requested.map(value => components(value));
  const keys = wanted.map(parts => parts.join("/"));
  if (new Set(keys.map(key => process.platform === "win32" ? key.toLowerCase() : key)).size !== keys.length) fail("duplicate capture path");
  const held: Held[] = [], files: Array<{ ref: Held; name: string }> = [];
  const keep = (ref: Held) => { held.push(ref); return ref; };
  const pinRoot = (): Held => {
    let current: Held;
    if (process.platform === "win32") {
      if (!/^[A-Za-z]:\\/.test(root)) fail("UNC/device roots unsupported");
      const drive = path.win32.parse(root).root;
      current = keep(winRoot(drive));
      for (const part of root.slice(drive.length).split("\\").filter(Boolean)) current = keep(winChild(current, part, true));
    } else {
      current = keep(posixHeld(fs.openSync("/", posixDirectoryFlags())));
      for (const part of root.split("/").filter(Boolean)) current = keep(posixChild(current, part, true));
    }
    return current;
  };
  try {
    const pinnedRoot = pinRoot();
    let total = 0;
    const identities = new Set<string>();
    for (let index = 0; index < wanted.length; index++) {
      const parts = wanted[index]; let parent = pinnedRoot;
      for (const part of parts.slice(0, -1)) parent = keep(process.platform === "win32" ? winChild(parent, part, true) : posixChild(parent, part, true));
      const leaf = keep(process.platform === "win32" ? winChild(parent, parts.at(-1)!, false) : posixChild(parent, parts.at(-1)!, false));
      if (!Number.isSafeInteger(leaf.meta.size) || leaf.meta.size < 0 || leaf.meta.size > maxBytes) fail("file size exceeds capture bound");
      total += leaf.meta.size;
      if (total > maxTotalBytes || identities.has(leaf.meta.identity)) fail("aggregate size or duplicate physical file");
      identities.add(leaf.meta.identity);
      if (leaf.meta.finalPath && !leaf.meta.finalPath.toLowerCase().startsWith(pinnedRoot.meta.finalPath!.replace(/\\$/, "").toLowerCase() + "\\")) fail("descriptor escaped registered root");
      const physicalPath = leaf.meta.finalPath ?? path.join(root, ...parts);
      if (forbiddenPrefixes.some(prefix => process.platform === "win32"
        ? physicalPath.toLowerCase().startsWith(prefix.replace(/\\$/, "").toLowerCase() + "\\")
        : physicalPath.startsWith(prefix.replace(/\/$/, "") + "/"))) fail("private factory state is outside artifact scope");
      files.push({ ref: leaf, name: keys[index] });
    }
    const captured = files.map(({ ref, name }) => {
      const bytes = ref.read();
      return { path: name, bytes, sha256: digest(bytes), identity: ref.meta.identity, stamp: ref.meta.stamp };
    });
    // Re-resolve names from the physical registered root, without following
    // links, before accepting the descriptor snapshot. This also detects
    // POSIX directory renames while the original descriptors remain open.
    const refreshedRoot = pinRoot();
    if (refreshedRoot.meta.identity !== pinnedRoot.meta.identity) fail("registered root changed during capture");
    for (let index = 0; index < files.length; index++) {
      const parts = wanted[index]; let parent = refreshedRoot;
      for (const part of parts.slice(0, -1)) parent = keep(process.platform === "win32" ? winChild(parent, part, true) : posixChild(parent, part, true));
      const leaf = keep(process.platform === "win32" ? winChild(parent, parts.at(-1)!, false) : posixChild(parent, parts.at(-1)!, false));
      if (leaf.meta.identity !== files[index].ref.meta.identity || leaf.meta.stamp !== files[index].ref.meta.stamp) fail("captured name or bytes changed");
    }
    for (const ref of held) {
      const end = ref.inspect();
      if (end.identity !== ref.meta.identity || end.directory !== ref.meta.directory || end.finalPath !== ref.meta.finalPath
        || (!end.directory && end.stamp !== ref.meta.stamp)) fail("object changed during capture");
    }
    return { rootIdentity: pinnedRoot.meta.identity, rootPath: pinnedRoot.meta.finalPath ?? root, files: captured };
  } finally {
    const errors: unknown[] = [];
    for (const ref of held.reverse()) { try { ref.close(); } catch (error) { errors.push(error); } }
    if (errors.length) throw new AggregateError(errors, "Factory capture handle cleanup failed");
  }
}
export function workspaceIdentity(root: string): string { return captureFiles(root, []).rootIdentity; }
