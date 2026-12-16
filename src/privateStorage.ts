import fs from "fs";
import * as os from "os";
import * as path from "path";
import { execFile, execFileSync } from "child_process";
import { randomBytes } from "crypto";
import { promisify } from "util";

/**
 * Owner-only storage on both OSes (W0-c, S8-12). One design, two mechanisms:
 *   POSIX  mode bits  (0o700 dir / 0o600 file; shared-writable = mode & 0o022 or a foreign uid)
 *   win32  a protected DACL granting ONLY the current user, SYSTEM and Administrators, applied and read by SID
 *          (icacls from the absolute System32 path, no shell, no PowerShell, no name-based parsing).
 * The DACL is read with `icacls <p> /save <file> /c` (UTF-16 SDDL), which is locale-independent. `platform`,
 * `exec`, `sddl`, `sid` and `fs` are injectable so the win32 parser/SID logic runs on Linux and the POSIX branch
 * runs on Windows. Twin of scripts/lib/private-file.js (parity: tests/integration/private-storage.test.ts).
 */
export const SID_SYSTEM = "S-1-5-18";
export const SID_ADMINISTRATORS = "S-1-5-32-544";
const SID_CREATOR_OWNER = "S-1-3-0";
export interface PrivateOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** execFileSync stand-in: (absolute exe, args) -> stdout; throws on a non-zero exit. */
  exec?: (file: string, args: string[]) => string;
  /** Async stand-in for the *Async functions; defaults to `exec` (wrapped) when given, else execFile. */
  execAsync?: (file: string, args: string[]) => Promise<string>;
  /** Supplies the DACL text for a path in place of `icacls /save` (tests). */
  sddl?: (target: string) => string;
  /** Owner SID for a path in place of the live GetNamedSecurityInfoW read (tests); undefined = no owner known. */
  owner?: (target: string) => string | undefined;
  /** Current user SID (tests); otherwise `whoami /user`. */
  sid?: string;
  /** POSIX owner check: a uid, or null to skip. Default process.getuid(). */
  uid?: number | null;
  fs?: Pick<typeof fs, "lstatSync" | "chmodSync" | "mkdirSync">;
  // (the *Async functions stat through fs.promises.lstat unless `fs` is injected)
  /** Directory for the private icacls /save scratch file (default os.tmpdir()). */
  scratchDir?: string;
}
export interface Ace { type: string; flags: string[]; mask: number; sid: string; raw: string }
/** `owner` is the O: field as a SID: from the SDDL text when it carries one, else read live with ownerSid() (`icacls /save` writes the DACL only). */
export interface Dacl { protected: boolean; aces: Ace[]; owner?: string }

const SDDL_SID: Record<string, string> = {
  SY: SID_SYSTEM, BA: SID_ADMINISTRATORS, BU: "S-1-5-32-545", BG: "S-1-5-32-546", PU: "S-1-5-32-547", AU: "S-1-5-11",
  WD: "S-1-1-0", CO: "S-1-3-0", CG: "S-1-3-1", IU: "S-1-5-4", NU: "S-1-5-2", AN: "S-1-5-7", LS: "S-1-5-19", NS: "S-1-5-20",
  OW: "S-1-3-4", RC: "S-1-5-12", LU: "S-1-5-32-559", RU: "S-1-5-32-554", SO: "S-1-5-32-549", AO: "S-1-5-32-548",
  CY: "S-1-5-32-569", PS: "S-1-5-10", SU: "S-1-5-6", ED: "S-1-5-9", RD: "S-1-5-32-555", BO: "S-1-5-32-551",
};
const SDDL_RIGHT: Record<string, number> = {
  GA: 0x10000000, GR: 0x80000000, GW: 0x40000000, GX: 0x20000000, RC: 0x20000, SD: 0x10000, WD: 0x40000, WO: 0x80000,
  FA: 0x1f01ff, FR: 0x120089, FW: 0x120116, FX: 0x1200a0,
};
const FULL_CONTROL = 0x1f01ff;
// write/append data, write EA, delete child, write attributes, DELETE, WRITE_DAC, WRITE_OWNER, GENERIC_WRITE, GENERIC_ALL
const WRITE_BITS = 0x2 | 0x4 | 0x10 | 0x40 | 0x100 | 0x10000 | 0x40000 | 0x80000 | 0x40000000 | 0x10000000;

function maskOf(rights: string): number {
  if (/^0x[0-9a-f]+$/i.test(rights)) return parseInt(rights, 16) >>> 0;
  if (/^\d+$/.test(rights)) return Number(rights) >>> 0;
  let mask = 0;
  for (let i = 0; i < rights.length; i += 2) mask |= SDDL_RIGHT[rights.slice(i, i + 2).toUpperCase()] ?? 0xffffffff; // unknown token: assume the worst
  return mask >>> 0;
}

// The SDDL line: an optional O:<owner> and G:<group> prefix, then D:<flags> followed by an ACE, a SACL or the end. The
// follow-on test is what keeps a path line such as `D:\work\dir` (a drive letter, not a DACL) from being taken for the DACL.
const SDDL_PRINCIPAL = String.raw`(S-\d+(?:-\d+)+|[A-Z]{2})`;
const DACL_HEAD = new RegExp(String.raw`^(?:O:${SDDL_PRINCIPAL})?(?:G:${SDDL_PRINCIPAL})?D:([A-Z]*)(?=\(|S:|$)`);

/** Parses the DACL (and the owner, when the text has an O: field) out of icacls /save text or bare SDDL; the SACL and the leading path line are ignored. */
export function parseSddl(text: string): Dacl {
  const line = text.split(/\r?\n/).map(l => l.trim()).find(l => DACL_HEAD.test(l));
  if (!line) throw new Error("No DACL found in icacls output");
  const found = DACL_HEAD.exec(line)!;
  const start = found[0].length - found[3].length - 2; // index of "D:"
  const sacl = line.indexOf("S:", start + 2); const dacl = sacl === -1 ? line.slice(start) : line.slice(start, sacl);
  const head = found[3];
  const owner = found[1] ? (SDDL_SID[found[1].toUpperCase()] ?? found[1].toUpperCase()) : undefined;
  const aces: Ace[] = [];
  for (const m of dacl.matchAll(/\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g)) {
    const f = m[1].split(";");
    if (f.length < 6) throw new Error("Unparseable ACE in icacls output");
    const trustee = f[5].trim().toUpperCase();
    aces.push({ type: f[0].toUpperCase(), flags: (f[1].toUpperCase().match(/../g) ?? []), mask: maskOf(f[2]), sid: SDDL_SID[trustee] ?? trustee, raw: m[0] });
  }
  return { protected: head.includes("P"), aces, ...(owner ? { owner } : {}) };
}

// An owner can always rewrite the DACL (implicit WRITE_DAC), so an owner outside the trusted set is as bad as a write ACE.
const ownerReason = (dacl: Dacl, trusted: Set<string>): string | null =>
  dacl.owner && !trusted.has(dacl.owner.toUpperCase()) ? `owned by another principal ${dacl.owner}` : null;

// -- Windows plumbing ----------------------------------------------------------------------------------------
function systemExe(name: string, env: NodeJS.ProcessEnv): string {
  const root = env.SystemRoot || env.SYSTEMROOT || env.windir || env.WINDIR;
  if (!root || !path.win32.isAbsolute(root)) throw new Error("Windows SystemRoot unavailable");
  return path.win32.join(root, "System32", name);
}
const defaultExec = (file: string, args: string[]): string => execFileSync(file, args, {
  encoding: "utf8", shell: false, windowsHide: true, timeout: 30000, maxBuffer: 1 << 20, stdio: ["ignore", "pipe", "pipe"],
});
const run = (o: PrivateOptions): ((file: string, args: string[]) => string) => o.exec ?? defaultExec;
const envOf = (o: PrivateOptions): NodeJS.ProcessEnv => o.env ?? process.env;
const platformOf = (o: PrivateOptions): NodeJS.Platform => o.platform ?? process.platform;
const SID_RE = /S-1-\d+(?:-\d+)+/;
let cachedSid: string | undefined; let scratch: string | undefined;

/** The current user's SID from `whoami /user` (absolute System32 path, no shell). */
export function currentUserSid(o: PrivateOptions = {}): string {
  if (o.sid) return o.sid;
  if (cachedSid && !o.exec) return cachedSid;
  const out = run(o)(systemExe("whoami.exe", envOf(o)), ["/user", "/fo", "csv", "/nh"]);
  const sid = SID_RE.exec(out)?.[0];
  if (!sid) throw new Error("Could not resolve the current user SID");
  if (!o.exec) cachedSid = sid;
  return sid;
}

/** The exact icacls argv that makes `p` owner-only (current user + SYSTEM + Administrators, inheritance removed). */
export function icaclsGrantArgs(p: string, sid: string, container: boolean): string[] {
  const rights = container ? "(OI)(CI)F" : "F";
  return [p, "/inheritance:r", "/grant:r", `*${sid}:${rights}`, `*${SID_SYSTEM}:${rights}`, `*${SID_ADMINISTRATORS}:${rights}`];
}

// icacls can only write a DACL to a file (/save), so reads go through one private scratch directory under TEMP.
// The /save output is trusted verification input, so the directory must not be writable by anyone else when it is used.
// mkdtemp cannot set a DACL: the new directory briefly carries TEMP's INHERITED ACL (on a shared TEMP that can include
// other principals) until the grant below replaces it. That window is real and is closed two ways rather than claimed
// away: (1) nothing is written there until the grant has run, and every file name we later create is 64 random bits we
// have not yet chosen, so a principal that raced into the window cannot pre-place one; (2) the directory must still be
// EMPTY after the grant, so an entry planted in the window fails the setup instead of being read back as an ACL.
// Only a scratch made with the REAL exec is cached: one made with an injected exec must not leak into later calls.
function scratchDirectory(o: PrivateOptions): string {
  if (o.scratchDir) return o.scratchDir;
  if (scratch && !o.exec) return scratch;
  const dir = makeScratch();
  try { run(o)(systemExe("icacls.exe", envOf(o)), icaclsGrantArgs(dir, currentUserSid(o), true)); sealScratch(dir); } catch (e) {
    try { fs.rmdirSync(dir); } catch { /* best effort: our own empty scratch directory */ }
    throw e;
  }
  return adoptScratch(dir, o);
}
const noScratch = (e: unknown): Error =>
  new Error(`Cannot read a Windows DACL: no usable temporary directory (os.tmpdir()=${os.tmpdir()}): ${(e as Error).message}`);
const plantedEntry = (dir: string): Error => new Error(`Refusing the ACL scratch directory ${dir}: an entry appeared before it was secured`);
function makeScratch(): string {
  try { return fs.mkdtempSync(path.join(os.tmpdir(), "evk-acl-")); } catch (e) { throw noScratch(e); }
}
function sealScratch(dir: string): void {
  if (fs.readdirSync(dir).length !== 0) throw plantedEntry(dir);
}
// fs.promises twins for the async path, so setting up the scratch directory never blocks the event loop either.
async function makeScratchAsync(): Promise<string> {
  try { return await fs.promises.mkdtemp(path.join(os.tmpdir(), "evk-acl-")); } catch (e) { throw noScratch(e); }
}
async function sealScratchAsync(dir: string): Promise<void> {
  if ((await fs.promises.readdir(dir)).length !== 0) throw plantedEntry(dir);
}
function adoptScratch(dir: string, o: PrivateOptions): string {
  process.once("exit", () => { try { fs.rmdirSync(dir); } catch { /* best effort: only our own empty scratch directory */ } });
  return o.exec || o.execAsync ? dir : (scratch = dir);
}

export function decodeSaved(raw: Buffer): string {
  if (raw.length >= 2 && raw[0] === 0xff && raw[1] === 0xfe) return raw.subarray(2).toString("utf16le");
  return raw.length >= 2 && raw[1] === 0 ? raw.toString("utf16le") : raw.toString("utf8");
}

// A missing target must surface as ENOENT for THAT path. `icacls /save <missing> /c` exits 0 ("Successfully processed 0
// files") and writes nothing, so without this the failure would read as a missing scratch file or "No DACL found".
function missingTarget(target: string): Error {
  return Object.assign(new Error(`ENOENT: no such file or directory, icacls '${target}'`), { code: "ENOENT", path: target, syscall: "icacls" });
}

// `icacls /save` writes the DACL only (no O: field), so the live owner comes from the kernel: GetNamedSecurityInfoW with
// OWNER_SECURITY_INFORMATION, then ConvertSidToStringSidW (both loaded by absolute DLL name through koffi, the native
// mechanism sessionFileLock/WindowsProcessSandbox already use; no process, no PATH lookup, no text parsing). It is a
// microsecond in-process call, so the async twins use it directly. Fails closed: if the owner cannot be read the answer
// is an error, never "no owner, so fine".
type OwnerApi = { read: (p: string) => string };
let ownerApi: OwnerApi | undefined;
function ownerImplementation(): OwnerApi {
  if (ownerApi) return ownerApi;
  const koffi = require("koffi") as typeof import("koffi");
  const advapi = koffi.load("advapi32.dll"), kernel = koffi.load("kernel32.dll");
  const getInfo = advapi.func("uint32_t __stdcall GetNamedSecurityInfoW(str16 name, int type, uint32_t info, _Out_ void **owner, _Out_ void **group, _Out_ void **dacl, _Out_ void **sacl, _Out_ void **sd)");
  const toText = advapi.func("int __stdcall ConvertSidToStringSidW(void *sid, _Out_ void **text)");
  const free = kernel.func("void * __stdcall LocalFree(void *memory)");
  return ownerApi = {
    read: (p: string): string => {
      const owner: unknown[] = [null], descriptor: unknown[] = [null];
      const status = getInfo(p, 1 /* SE_FILE_OBJECT */, 1 /* OWNER_SECURITY_INFORMATION */, owner, null, null, null, descriptor) as number;
      if (status === 2 || status === 3) throw missingTarget(p);
      if (status !== 0) throw new Error(`Cannot read the owner of ${p}: Windows error ${status}`);
      try {
        const text: unknown[] = [null];
        if (!toText(owner[0], text)) throw new Error(`Cannot read the owner of ${p}: SID conversion failed`);
        try { return String(koffi.decode(text[0], "char16_t", -1)).toUpperCase(); } finally { free(text[0]); }
      } finally { free(descriptor[0]); }
    },
  };
}
/** The owner of `target` as a SID string (win32 only; throws ENOENT for a missing path). */
export function ownerSid(target: string): string { return ownerImplementation().read(target); }
// The real owner is read only on a real, un-injected Windows read; every test seam (sddl/exec/fs/owner) supplies its own.
const liveOwner = (o: PrivateOptions): boolean =>
  !o.sddl && !o.exec && !o.execAsync && !o.fs && process.platform === "win32" && platformOf(o) === "win32";
function withOwner(dacl: Dacl, target: string, o: PrivateOptions): Dacl {
  if (dacl.owner) return dacl;
  const owner = o.owner ? o.owner(target) : liveOwner(o) ? ownerSid(target) : undefined;
  return owner ? { ...dacl, owner: owner.toUpperCase() } : dacl;
}
function readDacl(target: string, o: PrivateOptions): Dacl {
  if (o.sddl) return withOwner(parseSddl(o.sddl(target)), target, o);
  (o.fs ?? fs).lstatSync(target);
  const out = path.join(scratchDirectory(o), `acl-${randomBytes(8).toString("hex")}.sddl`);
  try {
    run(o)(systemExe("icacls.exe", envOf(o)), [target, "/save", out, "/c"]);
    let raw: Buffer;
    try { raw = fs.readFileSync(out); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") throw missingTarget(target); throw e; }
    // icacls /save writes UTF-16LE, with no BOM on current Windows: detect by BOM or by the interleaved NULs.
    return withOwner(parseSddl(decodeSaved(raw)), target, o);
  } finally { try { fs.unlinkSync(out); } catch { /* the file may never have been written */ } }
}

// -- async twins (win32 only matters): the sync functions block the event loop for one icacls round trip (~0.2 s) per
// call, which a server must not do per request. Same argv, same parser, same scratch rules, via execFile.
const execFileAsync = promisify(execFile);
const defaultExecAsync = async (file: string, args: string[]): Promise<string> =>
  (await execFileAsync(file, args, { encoding: "utf8", windowsHide: true, timeout: 30000, maxBuffer: 1 << 20 })).stdout;
const runAsync = (o: PrivateOptions): ((file: string, args: string[]) => Promise<string>) =>
  o.execAsync ?? (o.exec ? (async (file, args) => o.exec!(file, args)) : defaultExecAsync);
let scratchPending: Promise<string> | undefined;

async function currentUserSidAsync(o: PrivateOptions): Promise<string> {
  if (o.sid) return o.sid;
  if (cachedSid && !o.exec && !o.execAsync) return cachedSid;
  const out = await runAsync(o)(systemExe("whoami.exe", envOf(o)), ["/user", "/fo", "csv", "/nh"]);
  const sid = SID_RE.exec(out)?.[0];
  if (!sid) throw new Error("Could not resolve the current user SID");
  if (!o.exec && !o.execAsync) cachedSid = sid;
  return sid;
}
async function scratchDirectoryAsync(o: PrivateOptions): Promise<string> {
  if (o.scratchDir) return o.scratchDir;
  if (scratch && !o.exec && !o.execAsync) return scratch;
  const cacheable = !o.exec && !o.execAsync;
  if (cacheable && scratchPending) return scratchPending;
  const made = (async () => {
    const dir = await makeScratchAsync();
    try { await runAsync(o)(systemExe("icacls.exe", envOf(o)), icaclsGrantArgs(dir, await currentUserSidAsync(o), true)); await sealScratchAsync(dir); } catch (e) {
      await fs.promises.rmdir(dir).catch(() => { /* best effort: our own empty scratch directory */ });
      throw e;
    }
    return adoptScratch(dir, o);
  })();
  if (cacheable) { scratchPending = made; made.then(() => { scratchPending = undefined; }, () => { scratchPending = undefined; }); }
  return made;
}
async function readDaclAsync(target: string, o: PrivateOptions): Promise<Dacl> {
  if (o.sddl) return withOwner(parseSddl(o.sddl(target)), target, o);
  await (o.fs ? Promise.resolve((o.fs).lstatSync(target)) : fs.promises.lstat(target));
  const out = path.join(await scratchDirectoryAsync(o), `acl-${randomBytes(8).toString("hex")}.sddl`);
  try {
    await runAsync(o)(systemExe("icacls.exe", envOf(o)), [target, "/save", out, "/c"]);
    let raw: Buffer;
    try { raw = await fs.promises.readFile(out); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") throw missingTarget(target); throw e; }
    return withOwner(parseSddl(decodeSaved(raw)), target, o);
  } finally { await fs.promises.unlink(out).catch(() => { /* the file may never have been written */ }); }
}

// -- shared-writable / private evaluation --------------------------------------------------------------------
/** Why `p` is writable by others, or null. win32: any Allow ACE with write/modify/append/full rights for a SID other than the current user, SYSTEM, Administrators. */
export function sharedWritableReason(p: string, o: PrivateOptions = {}): string | null {
  if (platformOf(o) !== "win32") {
    const stat = (o.fs ?? fs).lstatSync(p);
    if ((stat.mode & 0o022) !== 0) return "writable by group or others";
    const uid = o.uid === undefined ? (typeof process.getuid === "function" ? process.getuid() : null) : o.uid;
    if (uid !== null && stat.uid !== uid) return "not owned by the current user";
    return null;
  }
  const trusted = new Set([currentUserSid(o).toUpperCase(), SID_SYSTEM, SID_ADMINISTRATORS]);
  return sharedWritableDaclReason(readDacl(p, o), trusted);
}
function sharedWritableDaclReason(dacl: Dacl, trusted: Set<string>): string | null {
  // Only ordinary Allow/Deny ACEs are understood; conditional/object grants must fail closed.
  const unsupported = dacl.aces.find(ace => ace.type !== "A" && ace.type !== "D");
  if (unsupported) return `unexpected ACE ${unsupported.raw}`;
  // An inherit-only CREATOR OWNER ACE (S-1-3-0) is a placeholder that resolves to the child's owner (us): ignored. Every other IO ACE still counts (it grants rights on children).
  const bad = dacl.aces.find(ace => ace.type === "A" && !trusted.has(ace.sid) && !(ace.sid === SID_CREATOR_OWNER && ace.flags.includes("IO")) && (ace.mask & WRITE_BITS) !== 0);
  return bad ? `an ACE grants write access to ${bad.sid}` : ownerReason(dacl, trusted);
}
/**
 * sharedWritableReason without blocking the event loop: the win32 branch awaits icacls instead of execFileSync. Same
 * answer for the same inputs (tests/integration/private-storage.test.ts compares them on one table).
 */
export async function sharedWritableReasonAsync(p: string, o: PrivateOptions = {}): Promise<string | null> {
  if (platformOf(o) !== "win32") {
    const stat = await (o.fs ? Promise.resolve(o.fs.lstatSync(p)) : fs.promises.lstat(p));
    if ((stat.mode & 0o022) !== 0) return "writable by group or others";
    const uid = o.uid === undefined ? (typeof process.getuid === "function" ? process.getuid() : null) : o.uid;
    if (uid !== null && stat.uid !== uid) return "not owned by the current user";
    return null;
  }
  const trusted = new Set([(await currentUserSidAsync(o)).toUpperCase(), SID_SYSTEM, SID_ADMINISTRATORS]);
  return sharedWritableDaclReason(await readDaclAsync(p, o), trusted);
}
export function assertNotSharedWritable(p: string, o: PrivateOptions = {}): void {
  const why = sharedWritableReason(p, o);
  if (why) throw new Error(`Unsafe private storage ${p}: ${why}`);
}

/**
 * Strict check: no group/other access at all (POSIX) / a protected DACL of exactly full-control Allow ACEs for the three trusted SIDs (win32).
 * `inherited: true` relaxes win32 to "no Allow ACE for any other principal" (an inherited, unprotected DACL passes), the
 * equivalent of the POSIX `mode & 0o77 === 0` test for a file created inside a private directory.
 */
export function privateReason(p: string, o: PrivateOptions & { inherited?: boolean } = {}): string | null {
  const container = (o.fs ?? fs).lstatSync(p).isDirectory();
  if (platformOf(o) !== "win32") {
    const stat = (o.fs ?? fs).lstatSync(p);
    if ((stat.mode & 0o77) !== 0) return "accessible by group or others";
    const uid = o.uid === undefined ? (typeof process.getuid === "function" ? process.getuid() : null) : o.uid;
    return uid !== null && stat.uid !== uid ? "not owned by the current user" : null;
  }
  const me = currentUserSid(o).toUpperCase(), trusted = new Set([me, SID_SYSTEM, SID_ADMINISTRATORS]);
  const dacl = readDacl(p, o);
  const owned = ownerReason(dacl, trusted); if (owned) return owned;
  if (o.inherited) {
    const unsupported = dacl.aces.find(ace => ace.type !== "A" && ace.type !== "D");
    if (unsupported) return `unexpected ACE ${unsupported.raw}`;
    const other = dacl.aces.find(ace => ace.type === "A" && !trusted.has(ace.sid));
    return other ? `ACE for another principal ${other.sid}` : null;
  }
  if (!dacl.protected) return "DACL inherits from its parent";
  const seen = new Set<string>();
  for (const ace of dacl.aces) {
    if (ace.type !== "A" || ace.flags.includes("ID")) return `unexpected ACE ${ace.raw}`;
    // IO (inherit-only) grants nothing on this object; NP (no-propagate) stops the grant reaching new children. Either makes a "full control" ACE not what it looks like.
    if (ace.flags.includes("IO") || ace.flags.includes("NP")) return `unexpected ACE flags ${ace.raw}`;
    if (!trusted.has(ace.sid)) return `ACE for another principal ${ace.sid}`;
    if ((ace.mask & FULL_CONTROL) !== FULL_CONTROL && !(ace.mask & 0x10000000)) return `ACE for ${ace.sid} is not full control`;
    if (container && !(ace.flags.includes("OI") && ace.flags.includes("CI"))) return `ACE for ${ace.sid} does not inherit`;
    // One ACE per trusted SID: a second one is either a redundant grant or a narrower/wider rewrite hiding behind the first.
    if (seen.has(ace.sid)) return `duplicate ACE for ${ace.sid}`;
    seen.add(ace.sid);
  }
  // Exact-set rule (as the PowerShell check this replaced): the current user, SYSTEM and Administrators must ALL be granted.
  const missing = [...trusted].find(s => !seen.has(s));
  return missing ? `no ACE for ${missing === me ? "the current user" : missing}` : null;
}
export function assertPrivate(p: string, o: PrivateOptions & { inherited?: boolean } = {}): void {
  const why = privateReason(p, o);
  if (why) throw new Error(`Private storage not established ${p}: ${why}`);
}

/** Make `p` owner-only: POSIX chmod 0o700/0o600; win32 icacls by SID. `verify` re-reads and asserts the result. */
export function ensurePrivate(p: string, o: PrivateOptions & { verify?: boolean } = {}): void {
  const f = o.fs ?? fs, stat = f.lstatSync(p);
  if (stat.isSymbolicLink()) throw new Error(`Refusing to secure a symbolic link: ${p}`);
  if (platformOf(o) === "win32") run(o)(systemExe("icacls.exe", envOf(o)), icaclsGrantArgs(p, currentUserSid(o), stat.isDirectory()));
  else f.chmodSync(p, stat.isDirectory() ? 0o700 : 0o600);
  if (o.verify) assertPrivate(p, o);
}

/**
 * mkdir whose created directories are owner-only on both OSes. POSIX: mode 0o700 at creation. win32 (where the mode
 * is ignored): every directory this call created is secured with ensurePrivate; a pre-existing directory is left
 * alone (verify it with assertNotSharedWritable/assertPrivate). Non-recursive throws EEXIST like fs.mkdirSync.
 * Returns the first directory created, or undefined.
 */
export function mkdirPrivateSync(dir: string, o: PrivateOptions & { recursive?: boolean } = {}): string | undefined {
  const f = o.fs ?? fs, recursive = o.recursive !== false;
  const made = (recursive ? f.mkdirSync(dir, { recursive: true, mode: 0o700 }) : (f.mkdirSync(dir, { mode: 0o700 }), dir)) as string | undefined;
  // Node on Windows returns the first created directory in extended-length form (\\?\D:\...): normalise it back.
  const first = made && platformOf(o) === "win32" ? made.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\(?=[A-Za-z]:\\)/, "") : made;
  if (first && platformOf(o) === "win32") {
    const parts = path.relative(first, dir).split(path.sep).filter(Boolean);
    let cur = first; ensurePrivate(cur, o);
    for (const part of parts) ensurePrivate(cur = path.join(cur, part), o);
  }
  return first;
}

// Async twins of ensurePrivate / mkdirPrivateSync for request-path code (SkillManager's remote-skill quarantine): the
// same icacls argv through execFile and the same directory walk, so the event loop is never blocked on win32.
// (No `verify`: callers that need the read-back use sharedWritableReasonAsync, which is awaited too.)
const asyncFs = (o: PrivateOptions) => o.fs
  ? { lstat: async (p: string) => o.fs!.lstatSync(p), chmod: async (p: string, m: number) => o.fs!.chmodSync(p, m),
      mkdir: async (p: string, opts: fs.MakeDirectoryOptions) => o.fs!.mkdirSync(p, opts) as string | undefined }
  : { lstat: fs.promises.lstat, chmod: fs.promises.chmod, mkdir: fs.promises.mkdir as (p: string, opts: fs.MakeDirectoryOptions) => Promise<string | undefined> };
export async function ensurePrivateAsync(p: string, o: PrivateOptions = {}): Promise<void> {
  const f = asyncFs(o), stat = await f.lstat(p);
  if (stat.isSymbolicLink()) throw new Error(`Refusing to secure a symbolic link: ${p}`);
  if (platformOf(o) === "win32") await runAsync(o)(systemExe("icacls.exe", envOf(o)), icaclsGrantArgs(p, await currentUserSidAsync(o), stat.isDirectory()));
  else await f.chmod(p, stat.isDirectory() ? 0o700 : 0o600);
}
export async function mkdirPrivate(dir: string, o: PrivateOptions & { recursive?: boolean } = {}): Promise<string | undefined> {
  const f = asyncFs(o), recursive = o.recursive !== false;
  const made = recursive ? await f.mkdir(dir, { recursive: true, mode: 0o700 }) : (await f.mkdir(dir, { mode: 0o700 }), dir);
  const first = made && platformOf(o) === "win32" ? made.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\(?=[A-Za-z]:\\)/, "") : made;
  if (first && platformOf(o) === "win32") {
    const parts = path.relative(first, dir).split(path.sep).filter(Boolean);
    let cur = first; await ensurePrivateAsync(cur, o);
    for (const part of parts) await ensurePrivateAsync(cur = path.join(cur, part), o);
  }
  return first;
}
