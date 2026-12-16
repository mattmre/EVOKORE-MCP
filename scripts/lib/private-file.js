'use strict';
/**
 * Owner-only storage for the CommonJS scripts (W0-c, S8-12). Twin of src/privateStorage.ts (kept in step by
 * tests/integration/private-storage.test.ts, which runs one table against both). POSIX: mode bits. win32: a
 * protected DACL for ONLY the current user, SYSTEM and Administrators, applied and read by SID with icacls from
 * the absolute System32 path (no shell, no PowerShell). `platform`, `exec`, `sddl`, `sid`, `uid`, `fs` and
 * `scratchDir` are injectable so each branch is testable on every host.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { randomBytes } = require('crypto');

const SID_SYSTEM = 'S-1-5-18';
const SID_ADMINISTRATORS = 'S-1-5-32-544';
const SID_CREATOR_OWNER = 'S-1-3-0';
const SDDL_SID = {
  SY: SID_SYSTEM, BA: SID_ADMINISTRATORS, BU: 'S-1-5-32-545', BG: 'S-1-5-32-546', PU: 'S-1-5-32-547', AU: 'S-1-5-11',
  WD: 'S-1-1-0', CO: 'S-1-3-0', CG: 'S-1-3-1', IU: 'S-1-5-4', NU: 'S-1-5-2', AN: 'S-1-5-7', LS: 'S-1-5-19', NS: 'S-1-5-20',
  OW: 'S-1-3-4', RC: 'S-1-5-12', LU: 'S-1-5-32-559', RU: 'S-1-5-32-554', SO: 'S-1-5-32-549', AO: 'S-1-5-32-548',
  CY: 'S-1-5-32-569', PS: 'S-1-5-10', SU: 'S-1-5-6', ED: 'S-1-5-9', RD: 'S-1-5-32-555', BO: 'S-1-5-32-551',
};
const SDDL_RIGHT = {
  GA: 0x10000000, GR: 0x80000000, GW: 0x40000000, GX: 0x20000000, RC: 0x20000, SD: 0x10000, WD: 0x40000, WO: 0x80000,
  FA: 0x1f01ff, FR: 0x120089, FW: 0x120116, FX: 0x1200a0,
};
const FULL_CONTROL = 0x1f01ff;
const WRITE_BITS = 0x2 | 0x4 | 0x10 | 0x40 | 0x100 | 0x10000 | 0x40000 | 0x80000 | 0x40000000 | 0x10000000;

function maskOf(rights) {
  if (/^0x[0-9a-f]+$/i.test(rights)) return parseInt(rights, 16) >>> 0;
  if (/^\d+$/.test(rights)) return Number(rights) >>> 0;
  let mask = 0;
  for (let i = 0; i < rights.length; i += 2) mask |= SDDL_RIGHT[rights.slice(i, i + 2).toUpperCase()] ?? 0xffffffff;
  return mask >>> 0;
}

// The SDDL line: an optional O:<owner> and G:<group> prefix, then D:<flags> followed by an ACE, a SACL or the end. The
// follow-on test is what keeps a path line such as `D:\work\dir` (a drive letter, not a DACL) from being taken for the DACL.
const SDDL_PRINCIPAL = String.raw`(S-\d+(?:-\d+)+|[A-Z]{2})`;
const DACL_HEAD = new RegExp(String.raw`^(?:O:${SDDL_PRINCIPAL})?(?:G:${SDDL_PRINCIPAL})?D:([A-Z]*)(?=\(|S:|$)`);

// Parses the DACL (and the owner, when the text has an O: field); `icacls /save` writes the DACL only, so the live owner is read separately (ownerSid).
function parseSddl(text) {
  const line = text.split(/\r?\n/).map(l => l.trim()).find(l => DACL_HEAD.test(l));
  if (!line) throw new Error('No DACL found in icacls output');
  const found = DACL_HEAD.exec(line);
  const start = found[0].length - found[3].length - 2; // index of "D:"
  const sacl = line.indexOf('S:', start + 2); const dacl = sacl === -1 ? line.slice(start) : line.slice(start, sacl);
  const head = found[3];
  const owner = found[1] ? (SDDL_SID[found[1].toUpperCase()] || found[1].toUpperCase()) : undefined;
  const aces = [];
  for (const m of dacl.matchAll(/\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g)) {
    const f = m[1].split(';');
    if (f.length < 6) throw new Error('Unparseable ACE in icacls output');
    const trustee = f[5].trim().toUpperCase();
    aces.push({ type: f[0].toUpperCase(), flags: (f[1].toUpperCase().match(/../g) || []), mask: maskOf(f[2]), sid: SDDL_SID[trustee] || trustee, raw: m[0] });
  }
  return owner ? { protected: head.includes('P'), aces, owner } : { protected: head.includes('P'), aces };
}

// An owner can always rewrite the DACL (implicit WRITE_DAC), so an owner outside the trusted set is as bad as a write ACE.
const ownerReason = (dacl, trusted) => dacl.owner && !trusted.has(dacl.owner.toUpperCase()) ? `owned by another principal ${dacl.owner}` : null;

function systemExe(name, env) {
  const root = env.SystemRoot || env.SYSTEMROOT || env.windir || env.WINDIR;
  if (!root || !path.win32.isAbsolute(root)) throw new Error('Windows SystemRoot unavailable');
  return path.win32.join(root, 'System32', name);
}
const defaultExec = (file, args) => execFileSync(file, args, {
  encoding: 'utf8', shell: false, windowsHide: true, timeout: 30000, maxBuffer: 1 << 20, stdio: ['ignore', 'pipe', 'pipe'],
});
const run = o => o.exec || defaultExec;
const envOf = o => o.env || process.env;
const platformOf = o => o.platform || process.platform;
const SID_RE = /S-1-\d+(?:-\d+)+/;
let cachedSid; let scratch;

function currentUserSid(o = {}) {
  if (o.sid) return o.sid;
  if (cachedSid && !o.exec) return cachedSid;
  const out = run(o)(systemExe('whoami.exe', envOf(o)), ['/user', '/fo', 'csv', '/nh']);
  const m = SID_RE.exec(out);
  if (!m) throw new Error('Could not resolve the current user SID');
  if (!o.exec) cachedSid = m[0];
  return m[0];
}

function icaclsGrantArgs(p, sid, container) {
  const rights = container ? '(OI)(CI)F' : 'F';
  return [p, '/inheritance:r', '/grant:r', `*${sid}:${rights}`, `*${SID_SYSTEM}:${rights}`, `*${SID_ADMINISTRATORS}:${rights}`];
}

// icacls can only write a DACL to a file (/save), so reads go through one private scratch directory under TEMP.
// The /save output is trusted verification input, so the directory must not be writable by anyone else when it is used.
// mkdtemp cannot set a DACL: the new directory briefly carries TEMP's INHERITED ACL (on a shared TEMP that can include
// other principals) until the grant below replaces it. That window is real and is closed two ways rather than claimed
// away: (1) nothing is written there until the grant has run, and every file name we later create is 64 random bits we
// have not yet chosen, so a principal that raced into the window cannot pre-place one; (2) the directory must still be
// EMPTY after the grant, so an entry planted in the window fails the setup instead of being read back as an ACL.
// Only a scratch made with the REAL exec is cached: one made with an injected exec must not leak into later calls.
function scratchDirectory(o) {
  if (o.scratchDir) return o.scratchDir;
  if (scratch && !o.exec) return scratch;
  let dir;
  try { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evk-acl-')); } catch (e) {
    throw new Error(`Cannot read a Windows DACL: no usable temporary directory (os.tmpdir()=${os.tmpdir()}): ${e && e.message}`);
  }
  try {
    run(o)(systemExe('icacls.exe', envOf(o)), icaclsGrantArgs(dir, currentUserSid(o), true));
    if (fs.readdirSync(dir).length !== 0) throw new Error(`Refusing the ACL scratch directory ${dir}: an entry appeared before it was secured`);
  } catch (e) {
    try { fs.rmdirSync(dir); } catch { /* best effort: our own empty scratch directory */ }
    throw e;
  }
  process.once('exit', () => { try { fs.rmdirSync(dir); } catch { /* best effort: only our own empty scratch directory */ } });
  return o.exec ? dir : (scratch = dir);
}

function decodeSaved(raw) {
  if (raw.length >= 2 && raw[0] === 0xff && raw[1] === 0xfe) return raw.subarray(2).toString('utf16le');
  return raw.length >= 2 && raw[1] === 0 ? raw.toString('utf16le') : raw.toString('utf8');
}

// A missing target must surface as ENOENT for THAT path. `icacls /save <missing> /c` exits 0 ("Successfully processed 0
// files") and writes nothing, so without this the failure would read as a missing scratch file or "No DACL found".
function missingTarget(target) {
  return Object.assign(new Error(`ENOENT: no such file or directory, icacls '${target}'`), { code: 'ENOENT', path: target, syscall: 'icacls' });
}

// `icacls /save` writes the DACL only (no O: field), so the live owner comes from the kernel: GetNamedSecurityInfoW with
// OWNER_SECURITY_INFORMATION, then ConvertSidToStringSidW (absolute DLL names through koffi, as sessionFileLock does; no
// process, no PATH lookup, no text parsing). Fails closed: an unreadable owner is an error, never "no owner, so fine".
let ownerApi;
function ownerImplementation() {
  if (ownerApi) return ownerApi;
  const koffi = require('koffi');
  const advapi = koffi.load('advapi32.dll'), kernel = koffi.load('kernel32.dll');
  const getInfo = advapi.func('uint32_t __stdcall GetNamedSecurityInfoW(str16 name, int type, uint32_t info, _Out_ void **owner, _Out_ void **group, _Out_ void **dacl, _Out_ void **sacl, _Out_ void **sd)');
  const toText = advapi.func('int __stdcall ConvertSidToStringSidW(void *sid, _Out_ void **text)');
  const free = kernel.func('void * __stdcall LocalFree(void *memory)');
  return ownerApi = {
    read(p) {
      const owner = [null], descriptor = [null];
      const status = getInfo(p, 1 /* SE_FILE_OBJECT */, 1 /* OWNER_SECURITY_INFORMATION */, owner, null, null, null, descriptor);
      if (status === 2 || status === 3) throw missingTarget(p);
      if (status !== 0) throw new Error(`Cannot read the owner of ${p}: Windows error ${status}`);
      try {
        const text = [null];
        if (!toText(owner[0], text)) throw new Error(`Cannot read the owner of ${p}: SID conversion failed`);
        try { return String(koffi.decode(text[0], 'char16_t', -1)).toUpperCase(); } finally { free(text[0]); }
      } finally { free(descriptor[0]); }
    },
  };
}
function ownerSid(target) { return ownerImplementation().read(target); }
// The real owner is read only on a real, un-injected Windows read; every test seam (sddl/exec/fs/owner) supplies its own.
const liveOwner = o => !o.sddl && !o.exec && !o.fs && process.platform === 'win32' && platformOf(o) === 'win32';
function withOwner(dacl, target, o) {
  if (dacl.owner) return dacl;
  const owner = o.owner ? o.owner(target) : liveOwner(o) ? ownerSid(target) : undefined;
  return owner ? { ...dacl, owner: owner.toUpperCase() } : dacl;
}
function readDacl(target, o) {
  if (o.sddl) return withOwner(parseSddl(o.sddl(target)), target, o);
  (o.fs || fs).lstatSync(target);
  const out = path.join(scratchDirectory(o), `acl-${randomBytes(8).toString('hex')}.sddl`);
  try {
    run(o)(systemExe('icacls.exe', envOf(o)), [target, '/save', out, '/c']);
    let raw;
    try { raw = fs.readFileSync(out); } catch (e) { if (e && e.code === 'ENOENT') throw missingTarget(target); throw e; }
    // icacls /save writes UTF-16LE, with no BOM on current Windows: detect by BOM or by the interleaved NULs.
    return withOwner(parseSddl(decodeSaved(raw)), target, o);
  } finally { try { fs.unlinkSync(out); } catch { /* the file may never have been written */ } }
}

function posixUid(o) { return o.uid === undefined ? (typeof process.getuid === 'function' ? process.getuid() : null) : o.uid; }

function sharedWritableReason(p, o = {}) {
  if (platformOf(o) !== 'win32') {
    const stat = (o.fs || fs).lstatSync(p);
    if ((stat.mode & 0o022) !== 0) return 'writable by group or others';
    const uid = posixUid(o);
    return uid !== null && stat.uid !== uid ? 'not owned by the current user' : null;
  }
  const trusted = new Set([currentUserSid(o).toUpperCase(), SID_SYSTEM, SID_ADMINISTRATORS]);
  // Only ordinary Allow/Deny ACEs are understood; conditional/object grants must fail closed.
  const dacl = readDacl(p, o);
  const unsupported = dacl.aces.find(ace => ace.type !== 'A' && ace.type !== 'D');
  if (unsupported) return `unexpected ACE ${unsupported.raw}`;
  // An inherit-only CREATOR OWNER ACE (S-1-3-0) is a placeholder that resolves to the child's owner (us): ignored. Every other IO ACE still counts (it grants rights on children).
  const bad = dacl.aces.find(ace => ace.type === 'A' && !trusted.has(ace.sid) && !(ace.sid === SID_CREATOR_OWNER && ace.flags.includes('IO')) && (ace.mask & WRITE_BITS) !== 0);
  return bad ? `an ACE grants write access to ${bad.sid}` : ownerReason(dacl, trusted);
}
function assertNotSharedWritable(p, o = {}) {
  const why = sharedWritableReason(p, o);
  if (why) throw new Error(`Unsafe private storage ${p}: ${why}`);
}

function privateReason(p, o = {}) {
  const container = (o.fs || fs).lstatSync(p).isDirectory();
  if (platformOf(o) !== 'win32') {
    const stat = (o.fs || fs).lstatSync(p);
    if ((stat.mode & 0o77) !== 0) return 'accessible by group or others';
    const uid = posixUid(o);
    return uid !== null && stat.uid !== uid ? 'not owned by the current user' : null;
  }
  const me = currentUserSid(o).toUpperCase(), trusted = new Set([me, SID_SYSTEM, SID_ADMINISTRATORS]);
  const dacl = readDacl(p, o);
  const owned = ownerReason(dacl, trusted); if (owned) return owned;
  if (o.inherited) {
    const unsupported = dacl.aces.find(ace => ace.type !== 'A' && ace.type !== 'D');
    if (unsupported) return `unexpected ACE ${unsupported.raw}`;
    const other = dacl.aces.find(ace => ace.type === 'A' && !trusted.has(ace.sid));
    return other ? `ACE for another principal ${other.sid}` : null;
  }
  if (!dacl.protected) return 'DACL inherits from its parent';
  const seen = new Set();
  for (const ace of dacl.aces) {
    if (ace.type !== 'A' || ace.flags.includes('ID')) return `unexpected ACE ${ace.raw}`;
    // IO (inherit-only) grants nothing on this object; NP (no-propagate) stops the grant reaching new children. Either makes a "full control" ACE not what it looks like.
    if (ace.flags.includes('IO') || ace.flags.includes('NP')) return `unexpected ACE flags ${ace.raw}`;
    if (!trusted.has(ace.sid)) return `ACE for another principal ${ace.sid}`;
    if ((ace.mask & FULL_CONTROL) !== FULL_CONTROL && !(ace.mask & 0x10000000)) return `ACE for ${ace.sid} is not full control`;
    if (container && !(ace.flags.includes('OI') && ace.flags.includes('CI'))) return `ACE for ${ace.sid} does not inherit`;
    // One ACE per trusted SID: a second one is either a redundant grant or a narrower/wider rewrite hiding behind the first.
    if (seen.has(ace.sid)) return `duplicate ACE for ${ace.sid}`;
    seen.add(ace.sid);
  }
  // Exact-set rule (as the PowerShell check this replaced): the current user, SYSTEM and Administrators must ALL be granted.
  const missing = [...trusted].find(s => !seen.has(s));
  return missing ? `no ACE for ${missing === me ? 'the current user' : missing}` : null;
}
function assertPrivate(p, o = {}) {
  const why = privateReason(p, o);
  if (why) throw new Error(`Private storage not established ${p}: ${why}`);
}

function ensurePrivate(p, o = {}) {
  const f = o.fs || fs, stat = f.lstatSync(p);
  if (stat.isSymbolicLink()) throw new Error(`Refusing to secure a symbolic link: ${p}`);
  if (platformOf(o) === 'win32') run(o)(systemExe('icacls.exe', envOf(o)), icaclsGrantArgs(p, currentUserSid(o), stat.isDirectory()));
  else f.chmodSync(p, stat.isDirectory() ? 0o700 : 0o600);
  if (o.verify) assertPrivate(p, o);
}

function mkdirPrivateSync(dir, o = {}) {
  const f = o.fs || fs, recursive = o.recursive !== false;
  const made = recursive ? f.mkdirSync(dir, { recursive: true, mode: 0o700 }) : (f.mkdirSync(dir, { mode: 0o700 }), dir);
  // Node on Windows returns the first created directory in extended-length form (\\?\D:\...): normalise it back.
  const first = made && platformOf(o) === 'win32' ? made.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\(?=[A-Za-z]:\\)/, '') : made;
  if (first && platformOf(o) === 'win32') {
    const parts = path.relative(first, dir).split(path.sep).filter(Boolean);
    let cur = first; ensurePrivate(cur, o);
    for (const part of parts) ensurePrivate(cur = path.join(cur, part), o);
  }
  return first;
}

module.exports = {
  SID_SYSTEM, SID_ADMINISTRATORS, parseSddl, decodeSaved, currentUserSid, icaclsGrantArgs, ownerSid,
  sharedWritableReason, assertNotSharedWritable, privateReason, assertPrivate, ensurePrivate, mkdirPrivateSync,
};
