import fs from "fs/promises";

function decodeUtf8Path(bytes: Buffer): string {
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

// Initialize native bindings only on platforms that need them. Keep the bound
// functions alive for the process lifetime; callers retain ownership of the fd.
let nativePath: ((fd: number) => string) | undefined;

function createNativePathResolver(): (fd: number) => string {
  const koffi = require("koffi") as typeof import("koffi");
  if (process.platform === "darwin") {
    const system = koffi.load("/usr/lib/libSystem.B.dylib");
    const fcntl = system.func("int fcntl(int fd, int command, ...)");
    return (fd) => {
      const buffer = Buffer.alloc(4096);
      // F_GETPATH is the Darwin descriptor-path operation (sys/fcntl.h).
      if (fcntl(fd, 50, "void *", buffer) !== 0) {
        throw new Error("Descriptor path lookup failed");
      }
      const end = buffer.indexOf(0);
      if (end <= 0) throw new Error("Descriptor path lookup returned an invalid path");
      return decodeUtf8Path(buffer.subarray(0, end));
    };
  }
  if (process.platform === "win32") {
    // Use Node's own libuv conversion, not another CRT's _get_osfhandle table.
    const node = koffi.load(null);
    const getHandle = node.func("void *uv_get_osfhandle(int fd)");
    const kernel = koffi.load("kernel32.dll");
    const getPath = kernel.func("uint32_t __stdcall GetFinalPathNameByHandleW(void *handle, void *buffer, uint32_t capacity, uint32_t flags)");
    return (fd) => {
      const capacity = 32768;
      const buffer = Buffer.alloc(capacity * 2);
      const length = getPath(getHandle(fd), buffer, capacity, 0);
      if (length === 0 || length >= capacity) throw new Error("Descriptor path lookup failed");
      const value = new TextDecoder("utf-16le", { fatal: true }).decode(buffer.subarray(0, length * 2));
      return normalizeWindowsDescriptorPath(value);
    };
  }
  throw new Error(`Descriptor path lookup is unsupported on ${process.platform}`);
}

/** Preserve component case: Windows directories can enable case sensitivity. */
export function normalizeWindowsDescriptorPath(value: string): string {
  if (value.includes("\0")) throw new Error("Invalid Windows file path");
  if (value.startsWith("\\\\?\\UNC\\")) value = "\\\\" + value.slice(8);
  else if (value.startsWith("\\\\?\\")) value = value.slice(4);
  if (/^[a-z]:\\/i.test(value)) return value[0].toUpperCase() + value.slice(1);
  if (value.startsWith("\\\\")) {
    const [server, share] = value.slice(2).split("\\");
    if (server && server !== "." && server !== "?" && share && share !== "." && share !== "..") return value;
  }
  throw new Error("Descriptor path is not an absolute Windows file path");
}

let nativeDriveType: ((root: string) => number) | undefined;

/** win32 GetDriveTypeW for a drive root such as "C:\\" (4 = DRIVE_REMOTE). Throws on other platforms or when koffi is unavailable. */
export function driveTypeOf(driveRoot: string): number {
  if (process.platform !== "win32") throw new Error(`Drive type lookup is unsupported on ${process.platform}`);
  if (!nativeDriveType) {
    const koffi = require("koffi") as typeof import("koffi");
    nativeDriveType = koffi.load("kernel32.dll").func("uint32_t __stdcall GetDriveTypeW(str16 root)") as (root: string) => number;
  }
  return nativeDriveType(driveRoot);
}

/** Resolve the actual opened object; no pathname-based fallback is permitted. */
export async function resolveDescriptorPath(fd: number): Promise<string> {
  if (!Number.isSafeInteger(fd) || fd < 0 || fd > 0x7fffffff) throw new Error("Invalid file descriptor");
  if (process.platform === "linux") {
    return decodeUtf8Path(await fs.realpath(`/proc/self/fd/${fd}`, { encoding: "buffer" }));
  }
  nativePath ??= createNativePathResolver();
  return nativePath(fd);
}
