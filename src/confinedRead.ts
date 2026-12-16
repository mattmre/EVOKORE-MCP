import fs from "fs/promises";
import { constants } from "fs";
import { StringDecoder } from "string_decoder";
import os from "os";
import path from "path";
import { resolveAllSessionsDirs } from "./SessionManifest";
import { resolveDescriptorPath, normalizeWindowsDescriptorPath, driveTypeOf } from "./descriptorPath";
import { isLegitimatelyMissingStateFile } from "./stateFileStatus";
import { ComplianceChecker } from "./ComplianceChecker";

/** Reject files and cumulative reads exceeding this byte count. */
export const MAX_CONFINED_FILE_BYTES = 32 * 1024 * 1024;
/** Abort a read once a single line grows past this byte count. */
export const MAX_CONFINED_LINE_BYTES = 256 * 1024;

/**
 * Callers branch on `code`, never on message text: OUTSIDE is a confinement denial (also what a missing path
 * outside every root reports, so existence is not an oracle); ENOENT_IN_ROOT is the only "absent" answer.
 */
export type ConfinedReadCode =
  | "OUTSIDE" | "ENOENT_IN_ROOT" | "UNAVAILABLE" | "NOT_REGULAR" | "TOO_LARGE" | "LINE_TOO_LONG"
  | "HARDLINK" | "UNVERIFIED" | "SENSITIVE" | "ROOT_REDIRECTED";

export class ConfinedReadError extends Error {
  readonly code: ConfinedReadCode;
  /** The underlying errno (EACCES, EPERM, EBUSY ...) when the failure came from a real fs call; undefined for policy refusals. */
  readonly errnoCode: string | undefined;
  constructor(message: string, code: ConfinedReadCode = "UNAVAILABLE", options?: { cause?: unknown; errnoCode?: string }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = "ConfinedReadError";
    this.code = code;
    this.errnoCode = options?.errnoCode;
  }
}

const outsideError = (filePath: string) => new ConfinedReadError(`Path is outside the allowed roots: ${filePath}`, "OUTSIDE");

type Platform = NodeJS.Platform;
const pathFor = (platform: Platform) => (platform === "win32" ? path.win32 : path.posix);

/** Case-fold only where the OS folds (win32); POSIX paths are compared exactly. Use for user-spelled paths, not realpaths. */
export const pathKey = (value: string, platform: Platform = process.platform) => (platform === "win32" ? value.toLowerCase() : value);
export const samePath = (a: string, b: string, platform: Platform = process.platform) => pathKey(a, platform) === pathKey(b, platform);

/**
 * Lexical absolute form of a caller-spelled path (no fs access). On win32 a \\?\X:\ prefix becomes X:\ and
 * \\?\UNC\ becomes \\; \\.\ and \\?\GLOBALROOT, \Volume{..}, pipe names stay \\-prefixed. Null for an embedded NUL.
 */
export function lexicalResolve(input: string, platform: Platform = process.platform): string | null {
  if (input.includes("\0")) return null;
  return stripVerbatim(pathFor(platform).resolve(input), platform);
}

/** win32 only: \\?\X:\ becomes X:\ and \\?\UNC\ becomes \\; everything else is returned unchanged. */
function stripVerbatim(spelled: string, platform: Platform): string {
  if (platform !== "win32") return spelled;
  if (/^\\\\\?\\UNC\\/i.test(spelled)) return "\\\\" + spelled.slice(8);
  if (/^\\\\\?\\[a-z]:\\/i.test(spelled)) return spelled.slice(4);
  return spelled;
}

/** Lexical containment through path.relative: win32 compares case-insensitively, POSIX exactly. */
export function lexicalInside(root: string, target: string, platform: Platform = process.platform): boolean {
  const p = pathFor(platform);
  const rel = p.relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${p.sep}`) && !p.isAbsolute(rel));
}

const WIN_RESERVED = /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(?:\..*)?$/i;
/** win32 only: an alternate data stream (':' after the drive prefix) or a reserved device name in any segment. */
function windowsUnsafeSpelling(resolved: string): boolean {
  const drive = /^[a-z]:\\/i.test(resolved);
  const rest = drive ? resolved.slice(2) : resolved;
  if (rest.includes(":")) return true;
  const segments = (drive ? resolved.slice(3) : resolved.slice(2)).split("\\").slice(drive ? 0 : 2);
  return segments.some(segment => WIN_RESERVED.test(segment.replace(/[. ]+$/, "")));
}

export interface ConfinedGateOptions { platform?: Platform; driveType?: (driveRoot: string) => number }

/** DRIVE_REMOTE from GetDriveTypeW. */
const DRIVE_REMOTE = 4;

/**
 * The pre-fs gate, shared by both OSes. It performs no I/O on the input path. A win32 input that is a UNC or
 * device path (\\server\share, \\.\, \\?\GLOBALROOT, pipes), names an alternate data stream or a reserved device,
 * or sits on a mapped network drive is refused unless it is lexically inside a candidate or real root (so a
 * UNC-hosted root such as \\wsl$ keeps working). POSIX has no such lexical alias class (// collapses, \ is a
 * filename byte), so a POSIX input is only normalised; escape aliases are caught by the realpath check.
 * `inLexical` tells the caller whether a later "missing" may be reported as in-root.
 */
export function confinedPathGate(filePath: string, rootsToTry: readonly string[], options: ConfinedGateOptions = {}): { resolved: string; inLexical: boolean } {
  const platform = options.platform ?? process.platform;
  const resolved = lexicalResolve(filePath, platform);
  if (resolved === null) throw outsideError(filePath);
  const inLexical = rootsToTry.some(root => {
    const lexicalRoot = lexicalResolve(root, platform);
    return lexicalRoot !== null && lexicalInside(lexicalRoot, resolved, platform);
  });
  if (platform === "win32") {
    if (windowsUnsafeSpelling(resolved)) throw outsideError(filePath);
    if (!inLexical) {
      if (resolved.startsWith("\\\\")) throw outsideError(filePath);
      const drive = /^[a-z]:\\/i.exec(resolved);
      if (drive) {
        let type: number;
        try { type = (options.driveType ?? driveTypeOf)(drive[0]); } catch { throw outsideError(filePath); }
        if (type === DRIVE_REMOTE) throw outsideError(filePath);
      }
    }
  }
  return { resolved, inLexical };
}

/** Regular files with more than one link can alias a file outside the roots; refused unless the operator opts in. */
export function hardlinkRefused(nlink: number, env: NodeJS.ProcessEnv = process.env): boolean {
  return nlink > 1 && !/^(?:1|true|yes)$/i.test(env.EVOKORE_CONFINED_ALLOW_HARDLINKS?.trim() ?? "");
}
const hardlinkError = (filePath: string) => new ConfinedReadError(`File has multiple hard links and is not readable: ${filePath}`, "HARDLINK");

let sensitivePolicy: ComplianceChecker | undefined;
function openedTargetIsSensitive(openedPath: string): boolean {
  try {
    sensitivePolicy ??= new ComplianceChecker();
    return sensitivePolicy.matchesSensitiveFilePathPolicy(openedPath);
  } catch {
    throw new ConfinedReadError("Cannot verify the opened file's sensitive-target policy; refusing read", "UNVERIFIED");
  }
}

function claudeProjectsDir(): string {
  const override = process.env.EVOKORE_CLAUDE_PROJECTS_DIR;
  if (override && override.trim()) return path.resolve(override.trim());
  return path.join(os.homedir(), ".claude", "projects");
}

/** Administrator-controlled roots; HTTP callers instead supply explicit owner roots. */
export function confinedRootCandidates(): string[] {
  return [path.resolve(__dirname, ".."), path.resolve(process.cwd()), ...resolveAllSessionsDirs(), claudeProjectsDir()];
}

function isInside(root: string, target: string): boolean {
  if (process.platform === "win32") {
    const normalizedRoot = normalizeWindowsDescriptorPath(root).replace(/\\+$/, "");
    const normalizedTarget = normalizeWindowsDescriptorPath(target);
    return normalizedTarget === normalizedRoot || normalizedTarget.startsWith(normalizedRoot + "\\");
  }
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel));
}

async function canonicalPath(candidate: string): Promise<string> {
  return new TextDecoder("utf-8", { fatal: true }).decode(await fs.realpath(candidate, { encoding: "buffer" }));
}

async function realDirectory(candidate: string): Promise<string | null> {
  try {
    const real = await canonicalPath(candidate);
    return (await fs.stat(real)).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

export async function allowedConfinedRoots(candidates?: readonly string[]): Promise<string[]> {
  const roots: string[] = [];
  for (const candidate of candidates ?? confinedRootCandidates()) {
    const real = await realDirectory(candidate);
    // realpath returns the volume's own case, so only a case-folding OS may differ from the spelling by case alone.
    if (candidates !== undefined && (real === null || !samePath(real, lexicalResolve(candidate) ?? candidate))) {
      throw new ConfinedReadError("Explicit confined root is unavailable or redirected", "ROOT_REDIRECTED");
    }
    if (real && !roots.includes(real)) roots.push(real);
  }
  return roots;
}

/** Refuse foreign explicit paths before probing their existence. */
function checkExplicitRoots(filePath: string, roots?: readonly string[]): void {
  if (roots === undefined) return;
  const target = lexicalResolve(filePath);
  if (target === null || !roots.some(root => { const lexicalRoot = lexicalResolve(root); return lexicalRoot !== null && lexicalInside(lexicalRoot, target); })) {
    throw outsideError(filePath);
  }
}

/** Path preparation is not read authorization; opened descriptors are checked again. */
export async function prepareConfinedFile(filePath: string, rootCandidates?: readonly string[]): Promise<string> {
  checkExplicitRoots(filePath, rootCandidates);
  return checkConfinedPath(filePath, await allowedConfinedRoots(rootCandidates), rootCandidates ?? confinedRootCandidates());
}

const missingCode = (error: unknown) => { const code = (error as NodeJS.ErrnoException)?.code; return code === "ENOENT" || code === "ENOTDIR"; };

/** An fs failure after the confinement checks: a vanished file is an in-root miss (the real path was verified in-root), anything else is unavailable (EBUSY, EPERM, EACCES ...). */
function postGateError(error: unknown, filePath: string): ConfinedReadError {
  if (error instanceof ConfinedReadError) return error;
  if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return new ConfinedReadError(`File not found: ${filePath}`, "ENOENT_IN_ROOT");
  const errnoCode = (error as NodeJS.ErrnoException)?.code;
  return new ConfinedReadError(`Cannot access file: ${filePath}`, "UNAVAILABLE", { cause: error, errnoCode: typeof errnoCode === "string" ? errnoCode : undefined });
}

/** Where a link-by-link walk of an in-root path stopped. */
interface LinkWalk {
  /** Deepest entry reached. Every link below the root was followed by hand, so this path holds no link component. */
  anchor: string;
  /** Every component existed. */
  complete: boolean;
  /** At least one link was crossed (the anchor may then live outside the lexical root). */
  viaLink: boolean;
  /** The final component was itself a link (a dangling one when the walk is incomplete). */
  leafLink: boolean;
  /** Stopped on something other than a plain miss: EACCES, EPERM, a read failure, the hop cap. */
  unknown: boolean;
}
const LINK_HOP_CAP = 40;
/** win32 readlink answers NT-namespace spellings: \??\X:\ is X:\, \??\UNC\ is \\, any other \??\ (a pipe, a device) stays in the device namespace so the gate refuses it. */
function ntTarget(target: string, win: boolean): string {
  if (!win || !target.startsWith("\\??\\")) return target;
  if (/^\\\?\?\\UNC\\/i.test(target)) return "\\\\" + target.slice(8);
  return /^\\\?\?\\[a-z]:\\/i.test(target) ? target.slice(4) : "\\\\.\\" + target.slice(4);
}

/**
 * Walks `resolved` component by component beneath the lexical root that contains it, with lstat and readlink only.
 * Every link target is gated BEFORE it is touched, so an in-root link aimed at a UNC, device or pipe spelling is
 * refused without a realpath ever contacting it (a gate failure propagates; the caller answers OUTSIDE). Relative
 * targets resolve against the real directory holding the link, as the kernel does. Null when no containing root
 * canonicalizes. The same walk judges both failures and, before realpath, successes.
 */
export async function walkLinks(resolved: string, candidateRoots: readonly string[], gate: (hop: string) => void): Promise<LinkWalk | null> {
  const win = process.platform === "win32";
  const p = pathFor(process.platform);
  const splitter = win ? /[\\/]+/ : /\/+/;
  let current: string | undefined;
  let queue: string[] = [];
  for (const root of candidateRoots) {
    const lexicalRoot = lexicalResolve(root);
    if (lexicalRoot === null || !lexicalInside(lexicalRoot, resolved)) continue;
    try { current = await canonicalPath(lexicalRoot); queue = p.relative(lexicalRoot, resolved).split(p.sep).filter(Boolean); break; } catch { /* try the next root */ }
  }
  if (current === undefined) return null;
  let hops = 0;
  let viaLink = false;
  let leafLink = false;
  const stopped = (unknown: boolean): LinkWalk => ({ anchor: current!, complete: false, viaLink, leafLink, unknown });
  while (queue.length > 0) {
    const name = queue.shift()!;
    if (name === ".") continue;
    if (name === "..") { current = p.dirname(current); continue; }
    const next = p.join(current, name);
    let entry: Awaited<ReturnType<typeof fs.lstat>>;
    try { entry = await fs.lstat(next); } catch (error) { return stopped(!missingCode(error)); }
    if (!entry.isSymbolicLink()) { current = next; continue; }
    if (++hops > LINK_HOP_CAP) return stopped(true);
    viaLink = true;
    if (queue.length === 0) leafLink = true;
    let target: string;
    try { target = stripVerbatim(ntTarget(await fs.readlink(next), win), process.platform); } catch { return stopped(true); }
    if (win && /^[a-z]:(?![\\/])/i.test(target)) return stopped(true); // drive-relative: no deterministic base
    const root = p.parse(target).root;
    // A win32 root-relative target (\x or /x) lives on the drive of the directory holding the link, not the process cwd's
    // drive, so the gate must judge it with that drive prepended (otherwise the DRIVE_REMOTE check looks at the wrong one).
    const driveRooted = win && /^[\\/]+$/.test(root);
    gate(root === "" ? p.join(current, target) : driveRooted ? p.parse(current).root + target.slice(root.length) : target);
    if (root !== "") current = driveRooted ? p.parse(current).root : root;
    queue = [...target.slice(root.length).split(splitter).filter(Boolean), ...queue];
  }
  return { anchor: current, complete: true, viaLink, leafLink, unknown: false };
}

/**
 * Order matters (8.3 names, aliases outside the roots that point in, symlinked workspaces, UNC-hosted roots):
 * gate (no I/O on the input), link walk (in-root inputs: lstat/readlink, every link target gated before it is
 * touched), lstat, realpath, real-root isInside, stat. A failure on a path that is not lexically inside a root
 * reports OUTSIDE, so a missing outside path and an existing one answer identically. A failure inside a root is
 * judged by where the walk really stands: only an anchor proven inside a real root may answer UNAVAILABLE or
 * ENOENT_IN_ROOT, so a miss, an EPERM or an EACCES beneath an in-root link that leads outside answers OUTSIDE like
 * the existing outside file would. (Outside spellings that alias in are the operator's own links and are not walked.)
 */
async function checkConfinedPath(filePath: string, roots: string[], lexicalRoots: readonly string[]): Promise<string> {
  const allRoots = [...lexicalRoots, ...roots];
  const { resolved, inLexical } = confinedPathGate(filePath, allRoots);
  const unavailable = () => new ConfinedReadError(`Cannot access file: ${filePath}`, "UNAVAILABLE");
  let walk: LinkWalk | null = null;
  if (inLexical) {
    try { walk = await walkLinks(resolved, allRoots, hop => { confinedPathGate(hop, allRoots); }); }
    catch (gated) { throw gated instanceof ConfinedReadError ? outsideError(filePath) : unavailable(); }
    if (walk === null) throw outsideError(filePath);
  }
  const failure = async (missing: boolean, entryExists: boolean): Promise<ConfinedReadError> => {
    if (walk === null) return outsideError(filePath);
    const anchor = await canonicalPath(walk.anchor).catch(() => null);
    // An anchor that will not canonicalize is in-root only if no link was crossed (it is then lexically beneath the root).
    if (!(anchor !== null ? roots.some(root => isInside(root, anchor)) : !walk.viaLink)) return outsideError(filePath);
    if (!missing) return unavailable();
    // A dangling in-root leaf link exists; a plain ENOENT/ENOTDIR needs the parent-exists check before it means "absent".
    if (walk.leafLink || entryExists || isLegitimatelyMissingStateFile(resolved)) return new ConfinedReadError(`File not found: ${filePath}`, "ENOENT_IN_ROOT");
    return unavailable();
  };
  if (walk !== null && !walk.complete) throw await failure(!walk.unknown, false);
  try { await fs.lstat(resolved); } catch (error) { throw await failure(missingCode(error), false); }
  let real: string;
  try { real = await canonicalPath(resolved); } catch (error) { throw await failure(missingCode(error), true); }
  if (!roots.some(root => isInside(root, real))) throw outsideError(filePath);
  let stat: Awaited<ReturnType<typeof fs.stat>>;
  try { stat = await fs.stat(real); } catch (error) { throw postGateError(error, filePath); }
  if (!stat.isFile()) throw new ConfinedReadError(`Not a regular file: ${filePath}`, "NOT_REGULAR");
  if (stat.size > MAX_CONFINED_FILE_BYTES) throw new ConfinedReadError(`File exceeds the ${MAX_CONFINED_FILE_BYTES} byte cap: ${filePath}`, "TOO_LARGE");
  if (hardlinkRefused(stat.nlink)) throw hardlinkError(filePath);
  return real;
}

/** Validate the object actually opened, not a pathname that can change between checks. Reads use the verified handle. */
async function openConfinedFile(filePath: string, rootCandidates?: readonly string[]) {
  checkExplicitRoots(filePath, rootCandidates);
  const roots = await allowedConfinedRoots(rootCandidates);
  const real = await checkConfinedPath(filePath, roots, rootCandidates ?? confinedRootCandidates());
  let handle: Awaited<ReturnType<typeof fs.open>>;
  try { handle = await fs.open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)); }
  catch (error) { throw postGateError(error, filePath); }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new ConfinedReadError(`Not a regular file: ${filePath}`, "NOT_REGULAR");
    if (stat.size > MAX_CONFINED_FILE_BYTES) throw new ConfinedReadError(`File exceeds the ${MAX_CONFINED_FILE_BYTES} byte cap: ${filePath}`, "TOO_LARGE");
    if (hardlinkRefused(stat.nlink)) throw hardlinkError(filePath);
    let openedPath: string;
    try {
      openedPath = await resolveDescriptorPath(handle.fd);
    } catch {
      throw new ConfinedReadError("Cannot verify the opened file's confined path; refusing read", "UNVERIFIED");
    }
    if (!roots.some(root => isInside(root, openedPath))) throw new ConfinedReadError(`Opened file is outside the allowed roots: ${filePath}`, "OUTSIDE");
    if (openedTargetIsSensitive(openedPath)) throw new ConfinedReadError(`Opened file matches the sensitive path policy: ${filePath}`, "SENSITIVE");
    return handle;
  } catch (error) {
    await handle.close();
    throw postGateError(error, filePath);
  }
}
/** Return metadata only after verifying the actual opened descriptor. */
export async function statConfinedFile(filePath: string, roots?: readonly string[]) {
  const handle = await openConfinedFile(filePath, roots);
  try { return await handle.stat(); }
  finally { await handle.close(); }
}

/** Bounded descriptor reads close on early return and enforce cumulative growth limits. */
export async function* iterateBoundedLines(filePath: string, rootCandidates?: readonly string[]): AsyncGenerator<string> {
  const handle = await openConfinedFile(filePath, rootCandidates);
  let totalBytes = 0;
  let buf = "";
  const overflow = () => new ConfinedReadError(`Line exceeds the ${MAX_CONFINED_LINE_BYTES} byte cap in ${filePath}`, "LINE_TOO_LONG");
  try {
    const chunk = Buffer.alloc(64 * 1024);
    const decoder = new StringDecoder("utf8");
    while (true) {
      const limit = Math.min(chunk.length, MAX_CONFINED_FILE_BYTES - totalBytes + 1);
      let bytesRead: number;
      try { ({ bytesRead } = await handle.read(chunk, 0, limit, null)); } catch (error) { throw postGateError(error, filePath); }
      totalBytes += bytesRead;
      if (totalBytes > MAX_CONFINED_FILE_BYTES) throw new ConfinedReadError(`File exceeds the ${MAX_CONFINED_FILE_BYTES} byte cap: ${filePath}`, "TOO_LARGE");
      buf += bytesRead ? decoder.write(chunk.subarray(0, bytesRead)) : decoder.end();
      let nl = buf.indexOf("\n");
      while (nl >= 0) {
        let line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (Buffer.byteLength(line) > MAX_CONFINED_LINE_BYTES) throw overflow();
        yield line;
        nl = buf.indexOf("\n");
      }
      const pendingLimit = MAX_CONFINED_LINE_BYTES + (buf.endsWith("\r") ? 1 : 0);
      if (Buffer.byteLength(buf) > pendingLimit) throw overflow();
      if (bytesRead === 0) break;
    }
    if (buf.length > 0) {
      if (Buffer.byteLength(buf) > MAX_CONFINED_LINE_BYTES) throw overflow();
      yield buf;
    }
  } finally {
    await handle.close();
  }
}
