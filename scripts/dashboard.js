#!/usr/bin/env node
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const net = require('net');
const hitlStateLock = require('./hitl-state-lock');
const { renameRetrySync } = require('./lib/atomic-replace');
const { listenLoopback } = require('./lib/dual-loopback');

const PORT = parseInt(process.env.EVOKORE_DASHBOARD_PORT || '8899', 10);
let DASHBOARD_LISTENER_PORT = PORT;
function resolveEvokoreHome() {
  const o = process.env.EVOKORE_HOME;
  if (o && String(o).trim()) return path.resolve(String(o).trim());
  return path.join(os.homedir(), '.evokore');
}
const EVOKORE_STATE_DIR = resolveEvokoreHome();
const SESSIONS_DIR = process.env.EVOKORE_SESSION_DIR
  ? path.resolve(process.env.EVOKORE_SESSION_DIR)
  : path.join(EVOKORE_STATE_DIR, 'sessions');
const SESSION_STORE_DIR = path.join(EVOKORE_STATE_DIR, 'session-store');
const AUDIT_FILE = path.join(EVOKORE_STATE_DIR, 'audit', 'audit.jsonl');
const PENDING_APPROVALS_FILE = path.join(EVOKORE_STATE_DIR, 'pending-approvals.json');
const DENIED_TOKENS_FILE = path.join(EVOKORE_STATE_DIR, 'denied-tokens.json');
const FULL_PENDING_TOKENS_FILE = path.join(EVOKORE_STATE_DIR, 'pending-tokens-full.json');
/** File-based HITL acknowledgements written by the dashboard HTTP approval API. */
const APPROVED_TOKENS_FILE = path.join(EVOKORE_STATE_DIR, 'approved-tokens.json');

// Bearer token auth (optional -- when unset, dashboard runs in local-only mode)
const DASHBOARD_TOKEN = process.env.EVOKORE_DASHBOARD_TOKEN || '';
const TOKEN_AUTH_ENABLED = !!DASHBOARD_TOKEN;

// RBAC role: admin (default for local-only), readonly (default for token mode)
const VALID_ROLES = ['admin', 'developer', 'readonly'];
const DASHBOARD_ROLE = (function() {
  const envRole = (process.env.EVOKORE_DASHBOARD_ROLE || '').toLowerCase();
  if (VALID_ROLES.includes(envRole)) return envRole;
  return TOKEN_AUTH_ENABLED ? 'readonly' : 'admin';
})();

// Role hierarchy: admin > developer > readonly
const ROLE_LEVEL = { admin: 3, developer: 2, readonly: 1 };

function hasRole(requiredRole) {
  return (ROLE_LEVEL[DASHBOARD_ROLE] || 0) >= (ROLE_LEVEL[requiredRole] || 0);
}

function parseHttpOrigin(value, requireCanonical = false) {
  if (typeof value !== 'string' || !value.trim() || value.trim() === 'null') return null;
  try {
    const parsed = new URL(value.trim());
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;
    if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) return null;
    if (requireCanonical && value !== parsed.origin) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

const DASHBOARD_PUBLIC_ORIGIN_RAW = (process.env.EVOKORE_DASHBOARD_PUBLIC_ORIGIN || '').trim();
const DASHBOARD_PUBLIC_ORIGIN_CONFIGURED = DASHBOARD_PUBLIC_ORIGIN_RAW.length > 0;
const DASHBOARD_PUBLIC_ORIGIN = DASHBOARD_PUBLIC_ORIGIN_CONFIGURED
  ? parseHttpOrigin(DASHBOARD_PUBLIC_ORIGIN_RAW)
  : null;

function getSingleHostHeader(req) {
  const rawHeaders = Array.isArray(req.rawHeaders) ? req.rawHeaders : null;
  if (rawHeaders) {
    const hostValues = [];
    for (let i = 0; i < rawHeaders.length; i += 2) {
      if (String(rawHeaders[i]).toLowerCase() === 'host') hostValues.push(rawHeaders[i + 1]);
    }
    if (hostValues.length !== 1) return null;
    return hostValues[0];
  }
  return req.headers && typeof req.headers.host === 'string' ? req.headers.host : null;
}

function parseHostAuthority(value) {
  if (typeof value !== 'string' || !value || value !== value.trim() || /[\\/%?#@\s]/.test(value)) return null;
  try {
    // Keep the raw port presence separate from URL.port. WHATWG URL parsing
    // normalizes a scheme's default port away (for example, :80 for http),
    // but Host validation must still compare an explicitly supplied port.
    const authorityMatch = value.startsWith('[')
      ? /^(\[[^\]]+\])(?::([0-9]+))?$/.exec(value)
      : /^([^:]+)(?::([0-9]+))?$/.exec(value);
    if (!authorityMatch) return null;

    const parsed = new URL('http://' + value);
    if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) return null;

    // URL canonicalizes alternate IPv4 spellings and IDNs. Do not let those
    // alternate wire authorities inherit trust from a canonical loopback name.
    const rawHostname = value.startsWith('[')
      ? value.slice(0, value.indexOf(']') + 1)
      : value.replace(/:\d+$/, '');
    if (!rawHostname || rawHostname.toLowerCase() !== parsed.hostname.toLowerCase()) return null;

    return {
      hostname: parsed.hostname.toLowerCase(),
      host: parsed.host.toLowerCase(),
      hasExplicitPort: authorityMatch[2] !== undefined,
      port: authorityMatch[2] === undefined ? null : Number(authorityMatch[2]),
    };
  } catch {
    return null;
  }
}

function effectiveAuthorityPort(authority, scheme) {
  if (authority.hasExplicitPort) return authority.port;
  return scheme === 'https:' ? 443 : 80;
}

function originAuthority(origin) {
  if (!origin) return null;
  try {
    const parsed = new URL(origin);
    return {
      hostname: parsed.hostname.toLowerCase(),
      scheme: parsed.protocol,
      port: Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80)),
    };
  } catch {
    return null;
  }
}

const DASHBOARD_PUBLIC_AUTHORITY = originAuthority(DASHBOARD_PUBLIC_ORIGIN);

// S9-11: the dashboard listens on 127.0.0.1 AND ::1, so a browser that resolved localhost to ::1 (Host: [::1]:port) is direct too.
// URL.hostname spells the IPv6 literal '[::1]'; a bare '::1' never reaches here (parseHostAuthority rejects it).
const DIRECT_LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);
function isDirectLoopbackAuthority(authority, req) {
  if (!authority || !DIRECT_LOOPBACK_HOSTNAMES.has(authority.hostname)) return false;
  const scheme = req.socket && req.socket.encrypted ? 'https:' : 'http:';
  return effectiveAuthorityPort(authority, scheme) === DASHBOARD_LISTENER_PORT;
}

function isTrustedDashboardHost(req) {
  const authority = parseHostAuthority(getSingleHostHeader(req));
  if (!authority) return false;
  if (DASHBOARD_PUBLIC_ORIGIN_CONFIGURED) {
    // A configured public origin switches the dashboard to proxy mode. Require
    // the public authority to reach this process unchanged so a proxy cannot
    // hide an attacker-controlled Host by rewriting it to a trusted loopback.
    // A malformed nonempty setting also fails closed for every Host.
    return !!DASHBOARD_PUBLIC_AUTHORITY &&
      authority.hostname === DASHBOARD_PUBLIC_AUTHORITY.hostname &&
      effectiveAuthorityPort(authority, DASHBOARD_PUBLIC_AUTHORITY.scheme) === DASHBOARD_PUBLIC_AUTHORITY.port;
  }

  return isDirectLoopbackAuthority(authority, req);
}

function rejectForbidden(res) {
  res.writeHead(403, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify({ error: 'Forbidden' }));
}

function getExpectedDashboardOrigin(req) {
  if (DASHBOARD_PUBLIC_ORIGIN_CONFIGURED) {
    // An invalid explicit value fails closed; do not fall back to proxy headers
    // or the internal origin when an operator supplied a public-origin policy.
    return DASHBOARD_PUBLIC_ORIGIN;
  }

  const authority = parseHostAuthority(getSingleHostHeader(req));
  if (!isDirectLoopbackAuthority(authority, req)) return null;
  const scheme = req.socket.encrypted ? 'https:' : 'http:';
  return parseHttpOrigin(scheme + '//' + authority.host);
}

function requireSameOrigin(req, res) {
  const requestOrigin = typeof req.headers.origin === 'string'
    ? parseHttpOrigin(req.headers.origin, true)
    : null;
  const expectedOrigin = getExpectedDashboardOrigin(req);
  if (requestOrigin && expectedOrigin && requestOrigin === expectedOrigin) return true;

  rejectForbidden(res);
  return false;
}

// Rate limiting for auth failures: track per IP
const authFailures = new Map(); // ip -> { count, firstFailureAt }
const RATE_LIMIT_WINDOW_MS = 60 * 1000; // 60 seconds
const RATE_LIMIT_MAX_FAILURES = 5;
const RATE_LIMIT_LOCKOUT_MS = 5 * 60 * 1000; // 5 minutes

function parseNumericIp(token) {
  if (typeof token !== 'string' || !/^[0-9a-f:.]+$/i.test(token)) return null;
  const family = net.isIP(token);
  if (family === 4) {
    const value = token.split('.').reduce((result, octet) => (result << 8n) | BigInt(octet), 0n);
    return { bits: 32, value, text: token, mapped: false };
  }
  if (family !== 6) return null;
  let expanded = token.toLowerCase();
  if (expanded.includes('.')) {
    const lastColon = expanded.lastIndexOf(':');
    const octets = expanded.slice(lastColon + 1).split('.').map(Number);
    expanded = expanded.slice(0, lastColon + 1) +
      ((octets[0] << 8) | octets[1]).toString(16) + ':' +
      ((octets[2] << 8) | octets[3]).toString(16);
  }
  const halves = expanded.split('::');
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const groups = halves.length === 2
    ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right]
    : left;
  const value = groups.reduce((result, group) => (result << 16n) | BigInt('0x' + group), 0n);
  if (value >> 32n === 0xffffn) {
    const ipv4 = value & 0xffffffffn;
    return { bits: 32, value: ipv4, text: [24n, 16n, 8n, 0n].map(shift => String((ipv4 >> shift) & 255n)).join('.'), mapped: true };
  }
  return { bits: 128, value, text: groups.map(group => parseInt(group, 16).toString(16)).join(':'), mapped: false };
}

function parseTrustedProxyCidrs(rawValue) {
  const raw = String(rawValue || '').trim();
  if (!raw) return [];
  const tokens = raw.split(',');
  if (raw.length > 4096 || tokens.length > 32) throw new Error('trusted proxy list exceeds its size limit');
  return tokens.map(value => {
    const parts = value.trim().split('/');
    const address = parts.length <= 2 && parseNumericIp(parts[0]);
    if (!address || (parts.length === 2 && !/^(0|[1-9][0-9]*)$/.test(parts[1]))) {
      throw new Error('trusted proxies must be numeric IP addresses or CIDRs');
    }
    let prefix = parts.length === 2 ? Number(parts[1]) : address.bits;
    if (address.mapped && parts.length === 2) {
      if (prefix < 96 || prefix > 128) throw new Error('mapped IPv6 proxy CIDR must use /96 through /128');
      prefix -= 96;
    }
    if (prefix <= 0 || prefix > address.bits) throw new Error('trusted proxy prefix is out of range; default routes are forbidden');
    const shift = BigInt(address.bits - prefix);
    if (((address.value >> shift) << shift) !== address.value) throw new Error('trusted proxy CIDR must name its network address');
    return { bits: address.bits, network: address.value >> shift, shift };
  });
}

// Trust is explicit and parsed before listening; malformed settings refuse startup.
const TRUSTED_PROXY_CIDRS = parseTrustedProxyCidrs(process.env.EVOKORE_DASHBOARD_TRUSTED_PROXIES);
function isTrustedProxyAddress(address) {
  return TRUSTED_PROXY_CIDRS.some(range => address.bits === range.bits && (address.value >> range.shift) === range.network);
}

function getClientIp(req) {
  const peerIp = req.socket.remoteAddress || '127.0.0.1';
  if (!TRUSTED_PROXY_CIDRS.length) return peerIp;
  const peer = parseNumericIp(peerIp);
  if (!peer || !isTrustedProxyAddress(peer)) return peerIp;
  const rawHeaders = Array.isArray(req.rawHeaders) ? req.rawHeaders : [];
  const values = [];
  for (let index = 0; index < rawHeaders.length; index += 2) {
    if (String(rawHeaders[index]).toLowerCase() === 'x-forwarded-for') values.push(rawHeaders[index + 1]);
  }
  if (values.length !== 1 || typeof values[0] !== 'string' || values[0].length > 2048) return null;
  const tokens = values[0].split(',');
  if (tokens.length > 32) return null;
  for (let index = tokens.length - 1; index >= 0; index--) {
    const address = parseNumericIp(tokens[index].trim());
    if (!address) return null;
    if (!isTrustedProxyAddress(address)) return address.text;
  }
  return null;
}

function rejectRateLimited(ip, res) {
  if (!isRateLimited(ip)) return false;
  applySecurityHeaders(res, true);
  res.writeHead(429, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Too many failed authentication attempts. Try again later.' }));
  return true;
}

function isRateLimited(ip) {
  const entry = authFailures.get(ip);
  if (!entry) return false;
  const now = Date.now();

  // Check if lockout period has passed
  if (entry.lockedUntil && now < entry.lockedUntil) return true;

  // Clean up expired entries
  if (now - entry.firstFailureAt > RATE_LIMIT_WINDOW_MS) {
    authFailures.delete(ip);
    return false;
  }

  return false;
}

function recordAuthFailure(ip) {
  const now = Date.now();
  const entry = authFailures.get(ip);

  if (!entry || (now - entry.firstFailureAt > RATE_LIMIT_WINDOW_MS)) {
    authFailures.set(ip, { count: 1, firstFailureAt: now, lockedUntil: null });
    return;
  }

  entry.count++;
  if (entry.count >= RATE_LIMIT_MAX_FAILURES) {
    entry.lockedUntil = now + RATE_LIMIT_LOCKOUT_MS;
  }
}

// Timing-safe token comparison using crypto.timingSafeEqual
function validateBearerToken(token) {
  if (!DASHBOARD_TOKEN) return false;
  const tokenBuffer = Buffer.from(token, 'utf8');
  const expectedBuffer = Buffer.from(DASHBOARD_TOKEN, 'utf8');
  if (tokenBuffer.length !== expectedBuffer.length) return false;
  return crypto.timingSafeEqual(tokenBuffer, expectedBuffer);
}

// Extract Bearer token from Authorization header
function extractBearerToken(req) {
  const authHeader = req.headers.authorization;
  if (!authHeader) return null;
  const trimmed = authHeader.trim();
  if (!/^Bearer\s+/i.test(trimmed)) return null;
  const token = trimmed.slice(7).trim();
  return token.length > 0 ? token : null;
}

function extractDashboardCookie(req) {
  const cookieHeader = req.headers.cookie || '';
  const match = cookieHeader.match(/(?:^|;\s*)evokore_dashboard_session=([^;]+)/);
  if (!match) return null;
  try {
    const token = decodeURIComponent(match[1]);
    return token.length > 0 ? token : null;
  } catch {
    return null;
  }
}

function dashboardSessionCookie(token, req, maxAge) {
  const configuredOriginIsSecure = !!DASHBOARD_PUBLIC_ORIGIN && DASHBOARD_PUBLIC_ORIGIN.startsWith('https://');
  const secure = !!(req.socket && req.socket.encrypted) || configuredOriginIsSecure;
  return 'evokore_dashboard_session=' + encodeURIComponent(token) +
    '; HttpOnly; SameSite=Strict; Path=/' +
    (secure ? '; Secure' : '') +
    (maxAge === 0 ? '; Max-Age=0' : '; Max-Age=' + String(maxAge));
}

// ---- Dashboard server-side sessions (in-memory, single process) ----
// The cookie carries an opaque random session id; the bearer token is never placed in a cookie.
// NOTE: sessions live in memory only -- a dashboard restart invalidates them.
const DASHBOARD_SESSION_TTL_MS = parseInt(process.env.EVOKORE_DASHBOARD_SESSION_TTL_MS || '', 10) || 30 * 60 * 1000; // 30 min, matches cookie Max-Age=1800
const MAX_DASHBOARD_SESSIONS = 1000;
const dashboardSessions = new Map(); // sessionId -> { issuedAt, expiresAt }

function createDashboardSession() {
  const now = Date.now();
  if (dashboardSessions.size >= MAX_DASHBOARD_SESSIONS) {
    // Evict expired entries first, then the oldest (Map preserves insertion order)
    for (const [id, session] of dashboardSessions) {
      if (session.expiresAt <= now) dashboardSessions.delete(id);
    }
    while (dashboardSessions.size >= MAX_DASHBOARD_SESSIONS) {
      dashboardSessions.delete(dashboardSessions.keys().next().value);
    }
  }
  const sessionId = crypto.randomBytes(32).toString('hex');
  dashboardSessions.set(sessionId, { issuedAt: now, expiresAt: now + DASHBOARD_SESSION_TTL_MS });
  return sessionId;
}

function validateDashboardSessionId(sessionId) {
  const session = dashboardSessions.get(sessionId);
  if (!session) return false;
  if (session.expiresAt <= Date.now()) {
    dashboardSessions.delete(sessionId); // lazy expiry
    return false;
  }
  return true;
}

function destroyDashboardSession(sessionId) {
  dashboardSessions.delete(sessionId); // idempotent for unknown ids
}

// Security headers applied to all responses
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self' 'unsafe-inline'"
};

const API_SECURITY_HEADERS = {
  ...SECURITY_HEADERS,
  'Cache-Control': 'no-store'
};

function applySecurityHeaders(res, isApi) {
  const headers = isApi ? API_SECURITY_HEADERS : SECURITY_HEADERS;
  for (const [key, value] of Object.entries(headers)) {
    res.setHeader(key, value);
  }
}

// Paths that bypass authentication (login page, auth status)
function isPublicPath(pathname) {
  return pathname === '/login' || pathname === '/api/auth/status' || pathname === '/api/auth/logout';
}

// Auth middleware -- returns true if request is authorized, false if response was sent
function requireAuth(req, res) {
  const url = new URL(req.url, 'http://localhost');

  // Public paths bypass auth
  if (isPublicPath(url.pathname)) return true;

  // If token auth not enabled, allow all (local-only mode)
  if (!TOKEN_AUTH_ENABLED) return true;

  const ip = getClientIp(req);
  if (ip === null) {
    rejectForbidden(res);
    return false;
  }
  if (rejectRateLimited(ip, res)) return false;

  const bearer = extractBearerToken(req);
  if (bearer && validateBearerToken(bearer)) {
    return true;
  }

  // Cookie path: the value is an opaque server-side session id, never the bearer token.
  // Old cookies that carry the raw bearer value are rejected here.
  const cookieSessionId = extractDashboardCookie(req);
  if (cookieSessionId && validateDashboardSessionId(cookieSessionId)) {
    return true;
  }

  // Record failure for rate limiting (only if a token was actually provided)
  const token = bearer || cookieSessionId;
  if (token) {
    recordAuthFailure(ip);
  }

  // For browser HTML requests without a token, redirect to login page
  const accept = req.headers.accept || '';
  if (accept.includes('text/html') && !token) {
    res.writeHead(302, { 'Location': '/login' });
    res.end();
    return false;
  }

  applySecurityHeaders(res, true);
  res.writeHead(401, {
    'Content-Type': 'application/json',
    'WWW-Authenticate': 'Bearer realm="EVOKORE Dashboard"'
  });
  res.end(JSON.stringify({ error: 'Unauthorized. Provide a valid Bearer token.' }));
  return false;
}

// Route-level RBAC authorization
// Returns true if the current dashboard role meets the requirement, false if response was sent
function requireRole(res, requiredRole) {
  if (hasRole(requiredRole)) return true;

  applySecurityHeaders(res, true);
  res.writeHead(403, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({
    error: 'Forbidden',
    detail: 'Requires role: ' + requiredRole + ', current role: ' + DASHBOARD_ROLE
  }));
  return false;
}

// Sanitize session IDs to prevent path traversal
function sanitizeSessionId(id) {
  if (!id || typeof id !== 'string') return '';
  return id.replace(/[^a-zA-Z0-9_-]/g, '_');
}

// Decode a URL path session ID without letting malformed escapes escape the request handler
function decodeSessionId(encodedId) {
  try {
    return sanitizeSessionId(decodeURIComponent(encodedId));
  } catch {
    return '';
  }
}

// Validate a displayed token prefix. Do not turn malformed input into another token.
function sanitizeTokenPrefix(prefix) {
  if (typeof prefix !== 'string' || !/^[a-f0-9]{8,16}$/i.test(prefix)) return '';
  return prefix.toLowerCase();
}

// Sanitize a full token (hex characters only, max 64 chars, must be exactly 32)
function sanitizeFullToken(token) {
  if (!token || typeof token !== 'string') return '';
  return token.replace(/[^a-f0-9]/gi, '').substring(0, 64);
}

// `o` ({ platform, fs, sleep }) is the atomic-replace injection point; win32 alone retries a transient EPERM/EACCES/EBUSY rename.
function writeJsonAtomically(file, value, o) {
  fs.mkdirSync(EVOKORE_STATE_DIR, { recursive: true, mode: 0o700 });
  const tmp = path.join(path.dirname(file), '.' + path.basename(file) + '.' + crypto.randomBytes(12).toString('hex') + '.tmp');
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    renameRetrySync(tmp, file, o);
  } catch (error) {
    try { fs.unlinkSync(tmp); } catch { /* keep the original write error */ }
    throw error;
  }
}

function readTokenState(file) {
  let content;
  try {
    content = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return [];
    throw err;
  }
  const parsed = JSON.parse(content);
  if (!Array.isArray(parsed)) throw new Error('Approval state must be an array');
  return parsed;
}

function readDeniedTokenState() {
  let raw;
  try {
    raw = fs.readFileSync(DENIED_TOKENS_FILE, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return [];
    throw new Error('Approval state unavailable');
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Approval state unavailable');
  }
  if (!Array.isArray(parsed) || !parsed.every(function(entry) {
    return entry && typeof entry === 'object' && !Array.isArray(entry)
      && typeof entry.token === 'string' && /^[0-9a-f]{32}$/i.test(entry.token)
      && typeof entry.deniedAt === 'number' && Number.isFinite(entry.deniedAt)
      && (entry.expiresAt === undefined || (typeof entry.expiresAt === 'number' && Number.isFinite(entry.expiresAt)));
  })) {
    throw new Error('Approval state unavailable');
  }
  return parsed;
}

async function withApprovalStateLock(operation, callback) {
  const result = await hitlStateLock.withLockAsync(EVOKORE_STATE_DIR, operation, callback, {
    timeoutMs: 250,
    retryMs: 20,
  });
  // The holder diagnostics + manual `--break-lock <nonce>` command go to the operator's stderr, never into the HTTP response.
  if (!result.acquired) console.error('[EVOKORE dashboard] HITL state lock unavailable (' + operation + '): busy\n' + hitlStateLock.describeBusy(EVOKORE_STATE_DIR));
  return result;
}

function tokenMatchesDenied(token, deniedEntries) {
  const tokenBuffer = Buffer.from(token.toLowerCase(), 'utf8');
  return deniedEntries.some(function(entry) {
    if (!entry || typeof entry.token !== 'string') return false;
    const deniedBuffer = Buffer.from(entry.token.toLowerCase(), 'utf8');
    return tokenBuffer.length === deniedBuffer.length && crypto.timingSafeEqual(tokenBuffer, deniedBuffer);
  });
}

// Read a JSONL file and parse each line
function readJsonl(filePath) {
  if (!fs.existsSync(filePath)) return [];
  try {
    return fs.readFileSync(filePath, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map(line => {
        try { return JSON.parse(line); } catch { return null; }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

// Read audit log entries from JSONL, newest first, with pagination
function readAuditEntries(limit, offset) {
  if (!fs.existsSync(AUDIT_FILE)) return [];
  try {
    const lines = fs.readFileSync(AUDIT_FILE, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean);

    // Parse all valid lines
    const entries = [];
    for (const line of lines) {
      try { entries.push(JSON.parse(line)); } catch { /* skip */ }
    }

    // Reverse to newest-first, then paginate
    entries.reverse();
    return entries.slice(offset, offset + limit);
  } catch {
    return [];
  }
}

// Get audit summary counts by eventType
function getAuditSummary() {
  if (!fs.existsSync(AUDIT_FILE)) return {};
  try {
    const lines = fs.readFileSync(AUDIT_FILE, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean);

    const counts = {};
    for (const line of lines) {
      try {
        const entry = JSON.parse(line);
        if (entry.eventType) {
          counts[entry.eventType] = (counts[entry.eventType] || 0) + 1;
        }
      } catch { /* skip */ }
    }
    return counts;
  } catch {
    return {};
  }
}

// Preserve the distinction between a valid empty artifact and a corrupt or
// unreadable artifact. Dashboard history must never turn damaged evidence into
// a normal-looking zero-count result.
function readJsonlArtifact(filePath) {
  let content;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    // An ENOENT can happen after a caller checks for an artifact (or while it
    // is being rotated); all other read failures mean the artifact is present
    // but unavailable.
    if (err && err.code === 'ENOENT') return { status: 'absent', events: [] };
    return { status: 'unreadable', events: [] };
  }

  const lines = content.split(/\r?\n/);
  const events = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      const event = JSON.parse(line);
      if (!event || typeof event !== 'object' || Array.isArray(event)) throw new Error('not an object');
      events.push(event);
    } catch {
      return { status: 'corrupt', events: [], line: i + 1 };
    }
  }
  return { status: 'valid', events };
}

// Derive HTTP session status from TTL/activity
function deriveHttpSessionStatus(data) {
  const DEFAULT_TTL_MS = 60 * 60 * 1000; // 1 hour, mirrors SessionIsolation default
  const ttl = parseInt(process.env.EVOKORE_SESSION_TTL_MS || '', 10) || DEFAULT_TTL_MS;
  const now = Date.now();
  const lastAccess = data.lastAccessedAt || data.createdAt || 0;
  if ((now - lastAccess) > ttl) return 'expired';
  return 'active';
}

function unreadableSessionRecord(id, type, recordStatus) {
  return {
    id,
    type,
    recordStatus,
    createdAt: null,
    lastActivity: null,
    status: 'unavailable',
    purpose: null,
    replayCount: null,
    evidenceCount: null,
    replayStatus: 'unavailable',
    evidenceStatus: 'unavailable',
    metadata: {},
  };
}

function classifySessionReadFailure(error) {
  return error && error.code === 'ENOENT' ? 'unavailable' : 'corrupt';
}

function hasPersistedTimestamp(record, keys) {
  return keys.some((key) => {
    const value = record[key];
    return (typeof value === 'string' && value.trim().length > 0) ||
      (typeof value === 'number' && Number.isFinite(value));
  });
}

function isIdentifiedHookManifest(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return false;
  if (typeof manifest.sessionId === 'string' && manifest.sessionId.trim().length > 0) return true;
  return manifest.continuityVersion !== undefined && manifest.continuityVersion !== null && manifest.continuityVersion !== '';
}

function isHookSidecarFile(filename) {
  // Replay and evidence artifacts are .jsonl. Session ids may end in
  // "-replay", so only the JSON sidecars the hooks actually write are skipped.
  return /-(?:tasks|tilldone-blocks|pre-compact)\.json$/i.test(filename);
}

function isValidHookSessionManifest(manifest) {
  return isIdentifiedHookManifest(manifest) &&
    hasPersistedTimestamp(manifest, ['createdAt', 'created', 'lastActivityAt']);
}

function isValidHttpSessionRecord(data) {
  return Boolean(data && typeof data === 'object' && !Array.isArray(data) &&
    typeof data.createdAt === 'number' && Number.isFinite(data.createdAt) &&
    typeof data.lastAccessedAt === 'number' && Number.isFinite(data.lastAccessedAt));
}

// Normalize a hook-side session manifest into the unified response shape
function normalizeHookSession(id, manifest) {
  const replayFile = path.join(SESSIONS_DIR, id + '-replay.jsonl');
  const evidenceFile = path.join(SESSIONS_DIR, id + '-evidence.jsonl');
  const replay = readJsonlArtifact(replayFile);
  const evidence = readJsonlArtifact(evidenceFile);
  return {
    id,
    type: 'hook',
    recordStatus: 'valid',
    createdAt: manifest.createdAt || manifest.created || null,
    lastActivity: manifest.lastActivityAt || manifest.lastActivity || null,
    status: manifest.status || null,
    purpose: manifest.purpose || null,
    replayCount: replay.status === 'valid' ? replay.events.length : null,
    evidenceCount: evidence.status === 'valid' ? evidence.events.length : null,
    replayStatus: replay.status,
    evidenceStatus: evidence.status,
    metadata: {
      replayPath: (manifest.artifacts && manifest.artifacts.replayLogPath) || null,
      evidencePath: (manifest.artifacts && manifest.artifacts.evidenceLogPath) || null,
      metrics: manifest.metrics || null
    }
  };
}

// Normalize an HTTP transport session (from FileSessionStore) into the unified response shape
function normalizeHttpSession(id, data) {
  return {
    id,
    type: 'http',
    recordStatus: 'valid',
    createdAt: data.createdAt || null,
    lastActivity: data.lastAccessedAt || null,
    status: deriveHttpSessionStatus(data),
    purpose: null,
    replayCount: 0,
    evidenceCount: 0,
    replayStatus: 'valid',
    evidenceStatus: 'valid',
    metadata: {
      activatedTools: data.activatedTools || [],
      role: data.role || null,
      rateLimitCounters: data.rateLimitCounters || {},
      sessionMetadata: data.metadata || {}
    }
  };
}

// Read hook-side sessions from ~/.evokore/sessions/
function readHookSessions() {
  if (!fs.existsSync(SESSIONS_DIR)) return [];
  const files = fs.readdirSync(SESSIONS_DIR);

  // Manifest files are {sessionId}.json. Sidecars such as
  // {id}-tilldone-blocks.json and {id}-pre-compact.json are not sessions.
  const manifestFiles = files.filter(f => f.endsWith('.json') && !f.endsWith('.tmp') && !isHookSidecarFile(f));

  return manifestFiles.flatMap(f => {
    const id = f.replace('.json', '');
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(path.join(SESSIONS_DIR, f), 'utf8'));
    } catch (error) {
      return [unreadableSessionRecord(id, 'hook', classifySessionReadFailure(error))];
    }
    if (!isIdentifiedHookManifest(manifest)) return [];
    if (!isValidHookSessionManifest(manifest)) {
      return [unreadableSessionRecord(id, 'hook', 'corrupt')];
    }
    return [normalizeHookSession(id, manifest)];
  });
}

// Read HTTP transport sessions from ~/.evokore/session-store/
function readHttpSessions() {
  if (!fs.existsSync(SESSION_STORE_DIR)) return [];
  const files = fs.readdirSync(SESSION_STORE_DIR);

  const jsonFiles = files.filter(f => f.endsWith('.json') && !f.endsWith('.tmp'));

  return jsonFiles.map(f => {
    const id = f.replace('.json', '');
    try {
      const data = JSON.parse(fs.readFileSync(path.join(SESSION_STORE_DIR, f), 'utf8'));
      if (!isValidHttpSessionRecord(data)) throw new Error('invalid HTTP session schema');
      return normalizeHttpSession(id, data);
    } catch (error) {
      return unreadableSessionRecord(id, 'http', classifySessionReadFailure(error));
    }
  });
}

// List all sessions with metadata, with optional filtering
// Reads from both ~/.evokore/sessions/ (hook) and ~/.evokore/session-store/ (http)
function listSessions(filters) {
  const hookSessions = readHookSessions();
  const httpSessions = readHttpSessions();

  // Deduplicate: if a session ID exists in both, prefer hook-side (richer metadata)
  const seen = new Set();
  const merged = [];

  for (const s of hookSessions) {
    seen.add(s.id);
    merged.push(s);
  }

  for (const s of httpSessions) {
    if (!seen.has(s.id)) {
      seen.add(s.id);
      merged.push(s);
    }
  }

  // Sort by actual time, regardless of whether a store emitted ISO text or
  // epoch milliseconds. Missing/invalid records stay visible at the end in a
  // deterministic id order instead of being compared as arbitrary strings.
  const timestampMillis = (value) => {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value !== 'string' || !value.trim()) return null;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  let sessions = merged.sort((a, b) => {
    const aTime = timestampMillis(a.lastActivity);
    const bTime = timestampMillis(b.lastActivity);
    if (aTime === null && bTime === null) return String(a.id).localeCompare(String(b.id));
    if (aTime === null) return 1;
    if (bTime === null) return -1;
    return bTime - aTime || String(a.id).localeCompare(String(b.id));
  });

  // Apply filters if provided
  if (filters) {
    if (filters.type) {
      sessions = sessions.filter(s => s.type === filters.type);
    }
    if (filters.status) {
      sessions = sessions.filter(s => s.status === filters.status);
    }
    if (filters.since) {
      const sinceDate = new Date(filters.since);
      if (!isNaN(sinceDate.getTime())) {
        const sinceISO = sinceDate.toISOString();
        const sinceMs = sinceDate.getTime();
        sessions = sessions.filter(s => {
          if (!s.lastActivity) return false;
          if (typeof s.lastActivity === 'number') return s.lastActivity >= sinceMs;
          return s.lastActivity >= sinceISO;
        });
      }
    }
  }

  return sessions;
}

// Return summary counts by session type
function getSessionTypeCounts() {
  const hookSessions = readHookSessions();
  const httpSessions = readHttpSessions();

  // Deduplicate for total count
  const seen = new Set();
  for (const s of hookSessions) seen.add(s.id);
  let httpUnique = 0;
  for (const s of httpSessions) {
    if (!seen.has(s.id)) httpUnique++;
  }

  return {
    hook: hookSessions.length,
    http: httpUnique,
    total: hookSessions.length + httpUnique
  };
}

// Build the dashboard projection from the full-token authority. The
// pending-approvals.json file is a truncated mirror and cannot disambiguate
// tokens that share their first eight characters.
function readPendingApprovals() {
  const entries = readTokenState(FULL_PENDING_TOKENS_FILE);
  const denied = readDeniedTokenState();
  const acknowledgements = readTokenState(APPROVED_TOKENS_FILE);
  const now = Date.now();
  const byToken = new Map();
  entries.forEach(function(entry) {
    if (!entry || typeof entry.token !== 'string' || !/^[0-9a-f]{32}$/.test(entry.token)
      || typeof entry.expiresAt !== 'number' || entry.expiresAt <= now
      || tokenMatchesDenied(entry.token, denied)) return;
    const key = entry.token.toLowerCase();
    const existing = byToken.get(key);
    if (!existing || (!existing.approvedAt && typeof entry.approvedAt === 'number')) {
      byToken.set(key, entry);
    }
  });
  const liveEntries = Array.from(byToken.values());
  const liveTokens = liveEntries.map(entry => entry.token.toLowerCase());

  function displayPrefix(token) {
    for (let length = 8; length <= Math.min(16, token.length); length++) {
      const prefix = token.slice(0, length);
      if (liveTokens.filter(candidate => candidate.startsWith(prefix)).length === 1) {
        return { prefix: prefix, ambiguous: false };
      }
    }
    return { prefix: token.slice(0, 16), ambiguous: true };
  }

  function fileApprovalFor(token) {
    const exact = acknowledgements.find(entry => entry && typeof entry.token === 'string'
      && entry.token.toLowerCase() === token);
    if (exact) return exact;
    // Older acknowledgements did not store the full token. Apply one only
    // when the prefix identifies exactly one live token.
    return acknowledgements.find(entry => entry && typeof entry.token !== 'string'
      && typeof entry.prefix === 'string' && /^[0-9a-f]{8,32}$/i.test(entry.prefix)
      && token.startsWith(entry.prefix.toLowerCase())
      && liveTokens.filter(candidate => candidate.startsWith(entry.prefix.toLowerCase())).length === 1);
  }

  return liveEntries.map(function(entry) {
    const token = entry.token.toLowerCase();
    const display = displayPrefix(token);
    const fileApproval = fileApprovalFor(token);
    const approvedAt = typeof entry.approvedAt === 'number'
      ? entry.approvedAt
      : (fileApproval && typeof fileApproval.approvedAt === 'number' ? fileApproval.approvedAt : undefined);
    return {
      token: display.prefix + '...',
      toolName: entry.toolName,
      expiresAt: entry.expiresAt,
      createdAt: entry.expiresAt - 5 * 60 * 1000,
      ...(display.ambiguous ? { ambiguous: true } : {}),
      ...(approvedAt !== undefined ? { approvedAt: approvedAt } : {}),
    };
  });
}

/**
 * Write a file-based approval ack for a unique live token prefix.
 * The dashboard GET projection reads the exact-token ack directly, so the
 * truncated pending-approvals.json mirror is not used for UI state.
 * The MCP process picks this up via SecurityManager.applyFileApprovals / validateToken.
 */
function approveTokenPrefix(prefix) {
  try {
    if (!prefix || typeof prefix !== 'string' || !/^[0-9a-fA-F]{8,16}$/.test(prefix)) return false;
    const denied = readDeniedTokenState();
    const normalizedPrefix = prefix.toLowerCase();
    const resolved = resolveFullTokenForPrefix(normalizedPrefix);
    if (resolved.error || tokenMatchesDenied(resolved.token, denied)) return false;
    const approvedAt = Date.now();
    let list = readTokenState(APPROVED_TOKENS_FILE);
    const alreadyApproved = list.some(function(entry) {
      return entry && (
        (typeof entry.token === 'string' && entry.token.toLowerCase() === resolved.token.toLowerCase()) ||
        (typeof entry.token !== 'string' && typeof entry.prefix === 'string' && resolved.token.toLowerCase().startsWith(entry.prefix.toLowerCase()))
      );
    });
    if (alreadyApproved) return false;
    list.push({ prefix: normalizedPrefix, token: resolved.token, approvedAt: approvedAt });
    if (list.length > 200) list = list.slice(-200);
    writeJsonAtomically(APPROVED_TOKENS_FILE, list);
    return true;
  } catch {
    return false;
  }
}

// Add a full token to the denied-tokens file (atomic write, timing-safe dedup)
function denyTokenFull(token) {
  try {
    if (!token || typeof token !== 'string' || !/^[0-9a-f]{32}$/i.test(token)) return false;
    const resolved = resolveFullTokenForPrefix(token.slice(0, 16));
    if (resolved.error || resolved.token.toLowerCase() !== token.toLowerCase()) return false;
    const denied = readDeniedTokenState();
    if (tokenMatchesDenied(token, denied)) return false;
    const deniedAt = Date.now();
    const retained = denied.filter(entry => entry.expiresAt === undefined || entry.expiresAt > deniedAt);
    retained.push({ token: token, deniedAt: deniedAt, expiresAt: resolved.expiresAt });
    writeJsonAtomically(DENIED_TOKENS_FILE, retained);

    // Remove the exact full-token record. The dashboard rebuilds its truncated
    // projection from this authority, so a sibling sharing an eight-character
    // display prefix stays visible and actionable.
    try {
      const fullRows = readTokenState(FULL_PENDING_TOKENS_FILE);
      const deniedEntry = fullRows.find(row => row && typeof row.token === 'string'
        && row.token.toLowerCase() === token.toLowerCase());
      writeJsonAtomically(FULL_PENDING_TOKENS_FILE, fullRows.filter(function(row) {
        return row && typeof row.token === 'string' && row.token.toLowerCase() !== token.toLowerCase();
      }));
      if (deniedEntry && fs.existsSync(PENDING_APPROVALS_FILE)) {
        const pendingRows = readTokenState(PENDING_APPROVALS_FILE);
        const matchingRows = pendingRows.map((row, index) => ({ row: row, index: index })).filter(item => {
          const row = item.row;
          if (!row || typeof row.token !== 'string' || typeof row.expiresAt !== 'number'
            || row.expiresAt !== deniedEntry.expiresAt) return false;
          const displayPrefix = row.token.replace(/\.\.\.$/, '').toLowerCase();
          return /^[0-9a-f]{8,32}$/.test(displayPrefix)
            && token.toLowerCase().startsWith(displayPrefix)
            && (typeof row.toolName !== 'string' || typeof deniedEntry.toolName !== 'string'
              || row.toolName === deniedEntry.toolName);
        });
        if (matchingRows.length === 1) {
          pendingRows.splice(matchingRows[0].index, 1);
          writeJsonAtomically(PENDING_APPROVALS_FILE, pendingRows);
        }
      }
    } catch {
      // The durable denial list suppresses both projections on the next read.
    }
    return true;
  } catch {
    return false;
  }
}

// Resolve a displayed prefix only on the server. Full capability tokens never
// cross the dashboard HTTP boundary or enter browser state.
function resolveFullTokenForPrefix(prefix) {
  if (!prefix || !/^[0-9a-fA-F]{8,16}$/.test(prefix)) {
    return { error: 'Invalid approval prefix', status: 400 };
  }
  try {
    const denied = readDeniedTokenState();
    const entries = readTokenState(FULL_PENDING_TOKENS_FILE);
    const now = Date.now();
    const matchingEntries = entries.filter(entry =>
      entry && typeof entry.token === 'string' && /^[0-9a-f]{32}$/.test(entry.token) &&
      entry.token.toLowerCase().startsWith(prefix.toLowerCase()) &&
      typeof entry.expiresAt === 'number' && entry.expiresAt > now &&
      !tokenMatchesDenied(entry.token, denied)
    );
    const matchesByToken = new Map();
    matchingEntries.forEach(entry => {
      if (!matchesByToken.has(entry.token.toLowerCase())) matchesByToken.set(entry.token.toLowerCase(), entry);
    });
    const matches = Array.from(matchesByToken.values());
    if (matches.length === 0) return { error: 'Approval is stale, expired, or no longer pending', status: 409 };
    if (matches.length > 1) return { error: 'Approval prefix is ambiguous', status: 409 };
    const acknowledgements = readTokenState(APPROVED_TOKENS_FILE);
    const liveTokens = Array.from(new Set(entries.filter(entry =>
      entry && typeof entry.token === 'string' && /^[0-9a-f]{32}$/.test(entry.token) &&
      typeof entry.expiresAt === 'number' && entry.expiresAt > now &&
      !tokenMatchesDenied(entry.token, denied)
    ).map(entry => entry.token.toLowerCase())));
    const approved = acknowledgements.some(entry => {
      if (!entry) return false;
      if (typeof entry.token === 'string') return entry.token.toLowerCase() === matches[0].token.toLowerCase();
      if (typeof entry.prefix !== 'string' || !/^[0-9a-f]{8,32}$/i.test(entry.prefix)) return false;
      const legacyPrefix = entry.prefix.toLowerCase();
      return matches[0].token.toLowerCase().startsWith(legacyPrefix)
        && liveTokens.filter(token => token.startsWith(legacyPrefix)).length === 1;
    });
    if (matches[0].approvedAt || approved) {
      return { error: 'Approval is stale, expired, or no longer pending', status: 409 };
    }
    return { token: matches[0].token, expiresAt: matches[0].expiresAt };
  } catch {
    return { error: 'Approval state unavailable', status: 503 };
  }
}

// Escape HTML to prevent XSS when rendering session data
function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Read the full request body as a string
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > 1024 * 10) { // 10KB limit
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString()));
    req.on('error', reject);
  });
}

// Login page HTML (shown when token auth is required)
const loginHTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <title>EVOKORE Dashboard - Login</title>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #e2e8f0; display: flex; align-items: center; justify-content: center; min-height: 100vh; }
    .login-box { background: #1e293b; border-radius: 12px; padding: 40px; width: 100%; max-width: 400px; border: 1px solid #334155; }
    h1 { color: #38bdf8; margin-bottom: 8px; font-size: 24px; }
    p { color: #94a3b8; margin-bottom: 24px; font-size: 14px; }
    label { color: #94a3b8; font-size: 13px; display: block; margin-bottom: 6px; }
    input { width: 100%; padding: 10px 14px; background: #0f172a; border: 1px solid #334155; border-radius: 6px; color: #e2e8f0; font-size: 14px; font-family: monospace; }
    input:focus { outline: none; border-color: #38bdf8; }
    button { width: 100%; padding: 10px; background: #0ea5e9; color: white; border: none; border-radius: 6px; cursor: pointer; font-size: 14px; font-weight: 600; margin-top: 16px; }
    button:hover { background: #0284c7; }
    .error { color: #f87171; font-size: 13px; margin-top: 12px; display: none; }
  </style>
</head>
<body>
  <div class="login-box">
    <h1>EVOKORE Dashboard</h1>
    <p>Enter your dashboard access token to continue.</p>
    <label for="token">Access Token</label>
    <input type="password" id="token" placeholder="Enter your dashboard token" autocomplete="off">
    <button onclick="doLogin()">Sign In</button>
    <div class="error" id="error">Invalid token. Please try again.</div>
  </div>
  <script>
    document.getElementById('token').addEventListener('keydown', function(e) {
      if (e.key === 'Enter') doLogin();
    });

    async function doLogin() {
      var token = document.getElementById('token').value.trim();
      if (!token) return;
      var errorEl = document.getElementById('error');
      errorEl.style.display = 'none';

      try {
        var res = await fetch('/api/auth/status', {
          headers: { 'Authorization': 'Bearer ' + token }
        });
        var data = await res.json();
        if (data.authenticated) {
          window.location.href = '/';
        } else {
          errorEl.style.display = 'block';
        }
      } catch (err) {
        errorEl.textContent = 'Connection error: ' + err.message;
        errorEl.style.display = 'block';
      }
    }
  </script>
</body>
</html>`;

// Self-contained HTML dashboard (sessions view)
const dashboardHTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <title>EVOKORE Session Dashboard</title>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #e2e8f0; padding: 20px; }
    h1 { color: #38bdf8; margin-bottom: 8px; }
    h2 { color: #94a3b8; margin: 16px 0 8px; font-size: 14px; text-transform: uppercase; letter-spacing: 1px; }
    nav { margin-bottom: 20px; display: flex; gap: 16px; }
    nav a { color: #38bdf8; text-decoration: none; padding: 6px 14px; border-radius: 6px; border: 1px solid #334155; font-size: 14px; }
    nav a:hover, nav a.active { background: #1e293b; border-color: #38bdf8; }
    .header-row { display: flex; align-items: center; justify-content: space-between; margin-bottom: 16px; flex-wrap: wrap; gap: 8px; }
    .auto-refresh-indicator { color: #64748b; font-size: 12px; }
    .auto-refresh-indicator .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: #4ade80; margin-right: 4px; animation: pulse 2s infinite; }
    @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }
    .sessions { display: grid; gap: 12px; }
    .session { display: block; width: 100%; background: #1e293b; color: inherit; font: inherit; text-align: left; border-radius: 8px; padding: 16px; cursor: pointer; border: 1px solid #334155; transition: border-color 0.15s; appearance: none; }
    .session:hover { border-color: #38bdf8; }
    .session:focus-visible { outline: 2px solid #38bdf8; outline-offset: 2px; }
    .session-unavailable { cursor: default; }
    .session .id { color: #38bdf8; font-weight: 600; font-family: monospace; }
    .session .purpose { color: #cbd5e1; margin-top: 4px; }
    .session .meta { color: #64748b; font-size: 13px; margin-top: 4px; display: flex; gap: 16px; flex-wrap: wrap; }
    .session .meta-item { display: flex; align-items: center; gap: 4px; }
    .session .status-badge { display: inline-block; font-size: 11px; padding: 2px 8px; border-radius: 4px; margin-left: 8px; font-weight: 600; }
    .status-active { background: #065f46; color: #6ee7b7; }
    .status-awaiting { background: #78350f; color: #fcd34d; }
    .status-completed { background: #1e3a5f; color: #93c5fd; }
    .status-expired { background: #7f1d1d; color: #fca5a5; }
    .status-other { background: #334155; color: #94a3b8; }
    .timeline { margin-top: 16px; }
    .event { display: flex; gap: 12px; padding: 8px 12px; border-left: 2px solid #334155; margin-left: 8px; font-size: 14px; }
    .event:hover { background: #1e293b; }
    .event .time { color: #64748b; font-size: 12px; min-width: 80px; flex-shrink: 0; }
    .event .tool { color: #4ade80; font-weight: 500; min-width: 120px; flex-shrink: 0; }
    .event .summary { color: #cbd5e1; word-break: break-all; }
    .event.evidence { border-left-color: #f59e0b; }
    .back { color: #38bdf8; cursor: pointer; margin-bottom: 16px; display: inline-block; text-decoration: none; }
    .back:hover { text-decoration: underline; }
    .stats { display: flex; gap: 24px; margin: 16px 0; flex-wrap: wrap; }
    .stat { background: #1e293b; padding: 12px 20px; border-radius: 8px; }
    .stat .value { font-size: 24px; font-weight: 700; color: #38bdf8; }
    .stat .label { color: #64748b; font-size: 12px; }
    .top-tools { margin-bottom: 16px; }
    .top-tools span { color: #4ade80; margin-right: 16px; font-size: 14px; }
    .empty { color: #64748b; padding: 40px; text-align: center; }
    .error { color: #f87171; padding: 16px; background: #1e293b; border-radius: 8px; }
    .notice { color: #fbbf24; padding: 10px 16px; background: #1e293b; border-radius: 8px; margin-top: 8px; font-size: 13px; }
    .loading { color: #64748b; }
    #app { max-width: 960px; margin: 0 auto; }
    .filter-bar { margin-bottom: 16px; display: flex; gap: 12px; flex-wrap: wrap; align-items: center; }
    .filter-bar input, .filter-bar select { background: #1e293b; border: 1px solid #334155; color: #e2e8f0; padding: 8px 12px; border-radius: 6px; font-size: 14px; }
    .filter-bar input { width: 100%; max-width: 300px; }
    .filter-bar select { min-width: 120px; }
    .filter-bar input:focus, .filter-bar select:focus { outline: none; border-color: #38bdf8; }
    .filter-bar label { color: #94a3b8; font-size: 13px; }
    .timestamp { color: #94a3b8; font-size: 12px; font-family: monospace; }
  </style>
</head>
<body>
  <div id="app">
    <div class="header-row">
      <h1>EVOKORE Session Dashboard</h1>
      <span class="auto-refresh-indicator"><span class="dot"></span>Auto-refresh 30s</span>
    </div>
    <nav>
      <a href="/" class="active">Sessions</a>
      <a href="/approvals">Approvals</a>
      <a href="#" onclick="logout(); return false;">Sign out</a>
    </nav>
    <div id="content"><p class="loading">Loading sessions...</p></div>
  </div>
  <script>
    var API = '';
    var refreshTimer = null;
    var sessionFilterState = { query: '', type: '', status: '', since: '' };
    var sessionLoadVersion = 0;

    // Auth-aware fetch wrapper: injects Bearer token from sessionStorage
    function authFetch(url, opts) {
      opts = opts || {};
      opts.headers = opts.headers || {};
      var token = sessionStorage.getItem('evokore_dashboard_token');
      if (token) opts.headers['Authorization'] = 'Bearer ' + token;
      return fetch(url, opts).then(function(res) {
        if (res.status === 401 || res.status === 302) {
          sessionStorage.removeItem('evokore_dashboard_token');
          window.location.href = '/login';
          return Promise.reject(new Error('Unauthorized'));
        }
        return res;
      });
    }

    function logout() {
      fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' })
        .finally(function() { window.location.href = '/login'; });
    }

    function esc(s) {
      if (!s) return '';
      return String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    function statusBadge(status) {
      if (!status) return '';
      if (status === 'active') return '<span class="status-badge status-active">active</span>';
      if (status === 'awaiting-purpose') return '<span class="status-badge status-awaiting">awaiting purpose</span>';
      if (status === 'completed') return '<span class="status-badge status-completed">completed</span>';
      if (status === 'expired') return '<span class="status-badge status-expired">expired</span>';
      return '<span class="status-badge status-other">' + esc(status) + '</span>';
    }

    function formatTime(ts) {
      if (!ts) return '--';
      try { return new Date(ts).toLocaleTimeString('en-US', { hour12: false }); } catch { return ts; }
    }

    function formatDate(ts) {
      if (!ts) return '';
      try { return new Date(ts).toLocaleString(); } catch { return ts; }
    }

    function relativeTime(ts) {
      if (!ts) return '';
      try {
        var diff = Date.now() - new Date(ts).getTime();
        if (diff < 60000) return 'just now';
        if (diff < 3600000) return Math.floor(diff / 60000) + 'm ago';
        if (diff < 86400000) return Math.floor(diff / 3600000) + 'h ago';
        return Math.floor(diff / 86400000) + 'd ago';
      } catch { return ''; }
    }

    function buildFilterUrl() {
      var params = new URLSearchParams();
      var statusFilter = document.getElementById('status-filter');
      var sinceFilter = document.getElementById('since-filter');
      var typeFilter = document.getElementById('type-filter');
      if (sessionFilterState.status) params.set('status', sessionFilterState.status);
      else if (statusFilter && statusFilter.value) params.set('status', statusFilter.value);
      if (sessionFilterState.since) params.set('since', sessionFilterState.since);
      else if (sinceFilter && sinceFilter.value) params.set('since', sinceFilter.value);
      if (sessionFilterState.type) params.set('type', sessionFilterState.type);
      else if (typeFilter && typeFilter.value) params.set('type', typeFilter.value);
      var qs = params.toString();
      return API + '/api/sessions' + (qs ? '?' + qs : '');
    }

    function updateSessionFilter(field, value) {
      sessionFilterState[field] = value || '';
      loadSessions();
    }

    function updateLocalSessionFilter(value) {
      sessionFilterState.query = value || '';
      filterSessionsLocal();
    }

    function sessionFilterBarHtml() {
      var html = '<div class="filter-bar">';
      html += '<label for="session-filter">Search: </label><input type="text" id="session-filter" placeholder="Search sessions..." oninput="updateLocalSessionFilter(this.value)">';
      html += '<label for="type-filter">Type: </label><select id="type-filter" onchange="updateSessionFilter(&quot;type&quot;, this.value)">';
      html += '<option value="">All</option>';
      html += '<option value="hook">Hook</option>';
      html += '<option value="http">HTTP</option>';
      html += '</select>';
      html += '<label for="status-filter">Status: </label><select id="status-filter" onchange="updateSessionFilter(&quot;status&quot;, this.value)">';
      html += '<option value="">All</option>';
      html += '<option value="active">Active</option>';
      html += '<option value="completed">Completed</option>';
      html += '<option value="awaiting-purpose">Awaiting Purpose</option>';
      html += '<option value="expired">Expired</option>';
      html += '</select>';
      html += '<label for="since-filter">Since: </label><input type="date" id="since-filter" onchange="updateSessionFilter(&quot;since&quot;, this.value)">';
      return html + '</div>';
    }

    function restoreSessionFilterControls() {
      var query = document.getElementById('session-filter');
      var type = document.getElementById('type-filter');
      var status = document.getElementById('status-filter');
      var since = document.getElementById('since-filter');
      if (query) query.value = sessionFilterState.query;
      if (type) type.value = sessionFilterState.type;
      if (status) status.value = sessionFilterState.status;
      if (since) since.value = sessionFilterState.since;
    }

    function typeBadge(type) {
      if (!type) return '';
      if (type === 'hook') return '<span class="status-badge" style="background:#1e3a5f;color:#93c5fd;margin-left:6px;">hook</span>';
      if (type === 'http') return '<span class="status-badge" style="background:#3b0764;color:#c4b5fd;margin-left:6px;">http</span>';
      return '<span class="status-badge status-other" style="margin-left:6px;">' + esc(type) + '</span>';
    }

    async function loadSessions() {
      var loadVersion = ++sessionLoadVersion;
      try {
        var url = buildFilterUrl();
        var res = await authFetch(url);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        var sessions = await res.json();
        if (loadVersion !== sessionLoadVersion) return;
        var content = document.getElementById('content');

        var html = sessionFilterBarHtml();

        if (!sessions.length) {
          html += '<p class="empty">No sessions found matching filters</p>';
          content.innerHTML = html;
          restoreSessionFilterControls();
          return;
        }

        html += '<div class="sessions" id="session-list">';
        for (var i = 0; i < sessions.length; i++) {
          var s = sessions[i];
          if (s.recordStatus && s.recordStatus !== 'valid') {
            html += '<div class="session session-unavailable" data-id="' + esc(s.id) + '" role="status" aria-label="Session ' + esc(s.id) + ' unavailable">';
            html += '<div class="id">' + esc(s.id) + '<span class="status-badge status-other">record ' + esc(s.recordStatus) + '</span></div>';
            html += '<div class="purpose">Session record unavailable; persisted state could not be read.</div>';
            html += '<div class="meta"><span class="meta-item">Record: unavailable</span></div></div>';
            continue;
          }
          html += '<button type="button" class="session" data-id="' + esc(s.id) + '" aria-label="Open session ' + esc(s.id) + '">';
          html += '<div class="id">' + esc(s.id) + typeBadge(s.type) + statusBadge(s.status) + '</div>';
          html += '<div class="purpose">' + esc(s.purpose || 'No purpose set') + '</div>';
          html += '<div class="meta">';
          html += '<span class="meta-item">Replay: ' + (s.replayStatus === 'valid' ? s.replayCount : (s.replayStatus === 'absent' ? '—' : 'Unavailable')) + '</span>';
          html += '<span class="meta-item">Evidence: ' + (s.evidenceStatus === 'valid' ? s.evidenceCount : (s.evidenceStatus === 'absent' ? '—' : 'Unavailable')) + '</span>';
          if (s.lastActivity) {
            html += '<span class="meta-item timestamp" title="' + esc(formatDate(s.lastActivity)) + '">' + relativeTime(s.lastActivity) + '</span>';
          }
          html += '</div></button>';
        }
        html += '</div>';
        content.innerHTML = html;
        var list = document.getElementById('session-list');
        list.addEventListener('click', function(event) {
          var button = event.target.closest('button.session');
          if (button && list.contains(button)) loadSession(button.dataset.id);
        });
        restoreSessionFilterControls();
        filterSessionsLocal();
      } catch (err) {
        if (loadVersion !== sessionLoadVersion) return;
        document.getElementById('content').innerHTML = sessionFilterBarHtml() + '<div class="error" role="alert">Failed to load sessions: ' + esc(err.message) + '</div>';
        restoreSessionFilterControls();
      }
    }

    function filterSessionsLocal() {
      var input = document.getElementById('session-filter');
      var query = (sessionFilterState.query || (input && input.value) || '').toLowerCase();
      var items = document.querySelectorAll('.session');
      for (var i = 0; i < items.length; i++) {
        var text = items[i].textContent.toLowerCase();
        items[i].style.display = text.indexOf(query) >= 0 ? '' : 'none';
      }
    }

    async function loadSession(id) {
      // Stop auto-refresh while viewing a single session
      if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }

      var content = document.getElementById('content');
      content.innerHTML = '<p class="loading">Loading session ' + esc(id) + '...</p>';

      try {
        var results = await Promise.all([
          authFetch(API + '/api/sessions/' + encodeURIComponent(id) + '/replay'),
          authFetch(API + '/api/sessions/' + encodeURIComponent(id) + '/evidence')
        ]);
        for (var statusIndex = 0; statusIndex < results.length; statusIndex++) {
          if (!results[statusIndex].ok && results[statusIndex].status !== 404) {
            throw new Error('Artifact unavailable (HTTP ' + results[statusIndex].status + ')');
          }
        }
        var replayAbsent = results[0].status === 404;
        var evidenceAbsent = results[1].status === 404;
        var replay = replayAbsent ? [] : await results[0].json();
        var evidence = evidenceAbsent ? [] : await results[1].json();
        if (!Array.isArray(replay) || !Array.isArray(evidence)) {
          throw new Error('Artifact response has invalid shape');
        }

        var allEvents = [];
        for (var r = 0; r < replay.length; r++) {
          allEvents.push({ ts: replay[r].ts, tool: replay[r].tool, summary: replay[r].summary, type: 'replay' });
        }
        for (var e = 0; e < evidence.length; e++) {
          allEvents.push({ ts: evidence[e].ts, tool: evidence[e].evidenceId || evidence[e].type, summary: evidence[e].type || '', type: 'evidence' });
        }
        allEvents.sort(function(a, b) { return (a.ts || '').localeCompare(b.ts || ''); });

        var toolCounts = {};
        for (var i = 0; i < replay.length; i++) {
          var t = replay[i].tool || 'unknown';
          toolCounts[t] = (toolCounts[t] || 0) + 1;
        }
        var topTools = Object.entries(toolCounts).sort(function(a, b) { return b[1] - a[1]; }).slice(0, 8);
        var uniqueToolCount = Object.keys(toolCounts).length;

        var html = '<a class="back" href="#" onclick="event.preventDefault(); startAutoRefresh(); loadSessions();">Back to sessions</a>';
        html += '<h2>Session: ' + esc(id) + '</h2>';
        if (replayAbsent || evidenceAbsent) {
          html += '<div class="notice">' + (replayAbsent ? 'Replay artifact absent on disk. ' : '') + (evidenceAbsent ? 'Evidence artifact absent on disk.' : '') + '</div>';
        }

        html += '<div class="stats">';
        html += '<div class="stat"><div class="value">' + replay.length + '</div><div class="label">Tool calls</div></div>';
        html += '<div class="stat"><div class="value">' + evidence.length + '</div><div class="label">Evidence items</div></div>';
        html += '<div class="stat"><div class="value">' + uniqueToolCount + '</div><div class="label">Unique tools</div></div>';
        html += '</div>';

        if (topTools.length) {
          html += '<h2>Top Tools</h2><div class="top-tools">';
          for (var j = 0; j < topTools.length; j++) {
            html += '<span>' + esc(topTools[j][0]) + ': ' + topTools[j][1] + '</span>';
          }
          html += '</div>';
        }

        html += '<h2>Timeline (' + allEvents.length + ' events)</h2>';
        html += '<div class="timeline">';
        for (var k = 0; k < allEvents.length; k++) {
          var ev = allEvents[k];
          html += '<div class="event ' + ev.type + '">';
          html += '<span class="time">' + formatTime(ev.ts) + '</span>';
          html += '<span class="tool">' + esc(ev.tool || '') + '</span>';
          html += '<span class="summary">' + esc(ev.summary || '') + '</span>';
          html += '</div>';
        }
        html += '</div>';

        content.innerHTML = html;
      } catch (err) {
        content.innerHTML = '<a class="back" href="#" onclick="event.preventDefault(); startAutoRefresh(); loadSessions();">Back to sessions</a>' +
          '<div class="error">Failed to load session: ' + esc(err.message) + '</div>';
      }
    }

    function startAutoRefresh() {
      if (refreshTimer) clearInterval(refreshTimer);
      refreshTimer = setInterval(loadSessions, 30000);
    }

    // Initial load and auto-refresh every 30 seconds
    loadSessions();
    startAutoRefresh();
  </script>
</body>
</html>`;

// Self-contained HTML approvals page
const approvalsHTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <title>EVOKORE HITL Approvals</title>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #e2e8f0; padding: 20px; }
    h1 { color: #38bdf8; margin-bottom: 8px; }
    h2 { color: #94a3b8; margin: 16px 0 8px; font-size: 14px; text-transform: uppercase; letter-spacing: 1px; }
    nav { margin-bottom: 20px; display: flex; gap: 16px; }
    nav a { color: #38bdf8; text-decoration: none; padding: 6px 14px; border-radius: 6px; border: 1px solid #334155; font-size: 14px; }
    nav a:hover, nav a.active { background: #1e293b; border-color: #38bdf8; }
    #app { max-width: 960px; margin: 0 auto; }
    .header-row { display: flex; align-items: center; justify-content: space-between; margin-bottom: 16px; flex-wrap: wrap; gap: 8px; }
    .auto-refresh-indicator { color: #64748b; font-size: 12px; }
    .auto-refresh-indicator .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: #4ade80; margin-right: 4px; animation: pulse 2s infinite; }
    @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }
    .empty { color: #64748b; padding: 40px; text-align: center; }
    .error { color: #f87171; padding: 16px; background: #1e293b; border-radius: 8px; }
    .loading { color: #64748b; }
    .approvals { display: grid; gap: 12px; }
    .approval-card { background: #1e293b; border-radius: 8px; padding: 16px; border: 1px solid #334155; transition: border-color 0.15s; }
    .approval-card.status-pending { border-left: 3px solid #fcd34d; }
    .approval-card.status-denied { border-left: 3px solid #f87171; opacity: 0.7; }
    .approval-card.status-approved { border-left: 3px solid #4ade80; opacity: 0.7; }
    .approval-card .tool-name { color: #4ade80; font-weight: 600; font-size: 16px; font-family: monospace; }
    .approval-card .token-prefix { color: #94a3b8; font-family: monospace; font-size: 13px; margin-top: 4px; }
    .approval-card .session-context { color: #38bdf8; font-size: 13px; margin-top: 4px; font-family: monospace; }
    .approval-card .timing { color: #64748b; font-size: 13px; margin-top: 8px; }
    .approval-card .time-remaining { font-weight: 600; }
    .approval-card .approval-status { display: inline-block; font-size: 11px; padding: 2px 8px; border-radius: 4px; font-weight: 600; margin-left: 8px; }
    .approval-status-pending { background: #78350f; color: #fcd34d; }
    .approval-status-ambiguous { background: #374151; color: #d1d5db; }
    .approval-status-denied { background: #7f1d1d; color: #fca5a5; }
    .approval-status-approved { background: #065f46; color: #6ee7b7; }
    .time-ok { color: #4ade80; }
    .time-warn { color: #fcd34d; }
    .time-danger { color: #f87171; }
    .approval-card .actions { margin-top: 12px; display: flex; gap: 8px; }
    .btn-approve { background: #065f46; color: #d1fae5; border: none; padding: 6px 16px; border-radius: 6px; cursor: pointer; font-size: 13px; font-weight: 500; }
    .btn-approve:hover { background: #047857; }
    .btn-approve:disabled { opacity: 0.5; cursor: not-allowed; }
    .btn-deny { background: #991b1b; color: #fecaca; border: none; padding: 6px 16px; border-radius: 6px; cursor: pointer; font-size: 13px; font-weight: 500; }
    .btn-deny:hover { background: #b91c1c; }
    .btn-deny:disabled { opacity: 0.5; cursor: not-allowed; }
    .stats { display: flex; gap: 24px; margin: 16px 0; flex-wrap: wrap; }
    .stat { background: #1e293b; padding: 12px 20px; border-radius: 8px; }
    .stat .value { font-size: 24px; font-weight: 700; color: #38bdf8; }
    .stat .label { color: #64748b; font-size: 12px; }
    .auto-refresh { color: #64748b; font-size: 12px; margin-top: 8px; }
    .denied-notice { color: #fcd34d; font-size: 12px; margin-top: 4px; }
    .capability-notice { color: #94a3b8; font-size: 12px; margin-top: 8px; }
    .last-updated { color: #475569; font-size: 11px; margin-top: 4px; }
    .polling-status { font-size: 12px; display: flex; align-items: center; gap: 6px; }
    .polling-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: #64748b; }
  </style>
</head>
<body>
  <div id="app">
    <div class="header-row">
      <h1>EVOKORE HITL Approvals</h1>
      <span id="polling-status" class="polling-status"><span class="polling-dot"></span>Polling (5s)</span>
    </div>
    <nav>
      <a href="/">Sessions</a>
      <a href="/approvals" class="active">Approvals</a>
      <a href="#" onclick="logout(); return false;">Sign out</a>
    </nav>
    <div id="content"><p class="loading">Loading pending approvals...</p></div>
    <div id="last-updated" class="last-updated" tabindex="-1"></div>
  </div>
  <script>
    var API = '';
    var pollTimer = null;
    var approvalLoadVersion = 0;
    var pendingMutations = Object.create(null);
    var cachedApprovals = [];
    var APPROVAL_MUTATION_TIMEOUT_MS = 10000;
    // Server-computed capability. The value is injected into this page only
    // after the request has passed the same role policy used by the mutation
    // routes; browser state can never grant the capability.
    var CAN_MUTATE_APPROVALS = __APPROVAL_MUTATION_CAPABILITY__;

    function logout() {
      fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' })
        .finally(function() { window.location.href = '/login'; });
    }

    // Auth-aware fetch wrapper: injects Bearer token from sessionStorage
    function authFetch(url, opts) {
      opts = opts || {};
      opts.headers = opts.headers || {};
      var token = sessionStorage.getItem('evokore_dashboard_token');
      if (token) opts.headers['Authorization'] = 'Bearer ' + token;
      return fetch(url, opts).then(function(res) {
        if (res.status === 401 || res.status === 302) {
          sessionStorage.removeItem('evokore_dashboard_token');
          window.location.href = '/login';
          return Promise.reject(new Error('Unauthorized'));
        }
        return res;
      });
    }

    function esc(s) {
      if (!s) return '';
      return String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    function formatTimeRemaining(expiresAt) {
      var remaining = expiresAt - Date.now();
      if (remaining <= 0) return { text: 'Expired', cls: 'time-danger' };
      var secs = Math.floor(remaining / 1000);
      var mins = Math.floor(secs / 60);
      secs = secs % 60;
      var text = mins + 'm ' + secs + 's';
      var cls = remaining > 120000 ? 'time-ok' : remaining > 30000 ? 'time-warn' : 'time-danger';
      return { text: text, cls: cls };
    }

    function formatDate(ts) {
      if (!ts) return '';
      try { return new Date(ts).toLocaleString(); } catch { return String(ts); }
    }

    function pendingMutationFor(prefix) {
      var activePrefixes = Object.keys(pendingMutations);
      for (var i = 0; i < activePrefixes.length; i++) {
        var activePrefix = activePrefixes[i];
        if (activePrefix === prefix || activePrefix.startsWith(prefix) || prefix.startsWith(activePrefix)) {
          return pendingMutations[activePrefix];
        }
      }
      return null;
    }

    async function mutateApproval(action, prefix) {
      if (!CAN_MUTATE_APPROVALS) return;
      if (pendingMutationFor(prefix)) return;
      pendingMutations[prefix] = action;
      renderApprovals(cachedApprovals);
      var controller = new AbortController();
      var didTimeout = false;
      var timeoutId = setTimeout(function() {
        didTimeout = true;
        controller.abort();
      }, APPROVAL_MUTATION_TIMEOUT_MS);
      var errorMessage = '';
      try {
        var res = await authFetch(API + '/api/approvals/' + action, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prefix: prefix }),
          signal: controller.signal
        });
        if (!res.ok) {
          var body = null;
          try { body = await res.json(); } catch { /* response may not be JSON */ }
          throw new Error(body && body.error ? body.error : 'HTTP ' + res.status);
        }
      } catch (err) {
        errorMessage = didTimeout ? 'Request timed out' : (err && err.message ? err.message : String(err));
      } finally {
        clearTimeout(timeoutId);
      }

      // The HTTP response or an uncertain timeout can change server state.
      // Keep both controls disabled until the list is fetched again.
      var refreshed = await loadApprovals();
      if (!refreshed) refreshed = await loadApprovals();
      if (!refreshed && !errorMessage) errorMessage = 'Action completed, but the current approvals could not be reloaded';
      delete pendingMutations[prefix];
      if (refreshed) renderApprovals(cachedApprovals);
      if (errorMessage) alert('Failed to ' + action + ' approval: ' + errorMessage);
    }

    async function denyToken(prefix) {
      return mutateApproval('deny', prefix);
    }

    async function approveToken(prefix) {
      return mutateApproval('approve', prefix);
    }

    function captureApprovalFocus() {
      var active = document.activeElement;
      var content = document.getElementById('content');
      if (!active || !content || !content.contains(active)) return null;
      if (active.classList && (active.classList.contains('btn-approve') || active.classList.contains('btn-deny'))) {
        lastApprovalControlId = active.id || null;
        return active.id || null;
      }
      if (active.id === 'approval-load-error') return lastApprovalControlId || 'last-updated';
      return null;
    }
    var lastApprovalControlId = null;

    function restoreApprovalFocus(controlId) {
      if (!controlId) return;
      var next = document.getElementById(controlId);
      if (next && !next.disabled && typeof next.focus === 'function') {
        next.focus();
        return;
      }
      var status = document.getElementById('last-updated');
      if (status && typeof status.focus === 'function') status.focus();
    }

    function renderApprovals(approvals) {
      var content = document.getElementById('content');
      var focusedControlId = captureApprovalFocus();

      // Update timestamp
      var updated = document.getElementById('last-updated');
      if (updated) updated.textContent = 'Last updated: ' + new Date().toLocaleTimeString();

      var pendingCount = 0;
      var approvedCount = 0;
      var deniedCount = 0;
      for (var c = 0; c < approvals.length; c++) {
        if (approvals[c].denied) deniedCount++;
        else if (approvals[c].approvedAt) approvedCount++;
        else pendingCount++;
      }

      var html = '<div class="stats">';
      html += '<div class="stat"><div class="value">' + pendingCount + '</div><div class="label">Pending</div></div>';
      if (approvedCount > 0) {
        html += '<div class="stat"><div class="value">' + approvedCount + '</div><div class="label">Approved</div></div>';
      }
      if (deniedCount > 0) {
        html += '<div class="stat"><div class="value">' + deniedCount + '</div><div class="label">Denied</div></div>';
      }
      html += '</div>';

      if (!approvals.length) {
        html += '<p class="empty">No pending approval tokens. Tokens appear here when a restricted tool is called and HITL approval is required.</p>';
        content.innerHTML = html;
        restoreApprovalFocus(focusedControlId);
        return;
      }

      html += '<div class="approvals">';
      for (var i = 0; i < approvals.length; i++) {
        var a = approvals[i];
        var prefix = String(a.token || '').replace('...', '');
        var pendingMutation = pendingMutationFor(prefix);
        var tr = formatTimeRemaining(a.expiresAt);
        var tokenDisplay = esc(a.token);
        var cardStatus = a.denied ? 'status-denied' : (a.approvedAt ? 'status-approved' : (a.ambiguous ? 'status-ambiguous' : 'status-pending'));
        var statusLabel = a.denied
          ? '<span class="approval-status approval-status-denied">denied</span>'
          : a.approvedAt
            ? '<span class="approval-status approval-status-approved">approved</span>'
            : a.ambiguous
              ? '<span class="approval-status approval-status-ambiguous">ambiguous</span>'
              : '<span class="approval-status approval-status-pending">pending</span>';

        html += '<div class="approval-card ' + cardStatus + '">';
        html += '<div class="tool-name">' + esc(a.toolName) + statusLabel + '</div>';
        html += '<div class="token-prefix">Token: ' + tokenDisplay + '</div>';
        if (a.sessionId) {
          html += '<div class="session-context">Session: ' + esc(a.sessionId) + '</div>';
        }
        html += '<div class="timing">Created: ' + formatDate(a.createdAt) + ' | Remaining: <span class="time-remaining ' + tr.cls + '">' + tr.text + '</span></div>';
        if (a.approvedAt && !a.denied) {
          html += '<div class="timing">Approved: ' + formatDate(a.approvedAt) + '</div>';
        }
        if (a.ambiguous && !a.approvedAt && !a.denied) {
          html += '<div class="timing">Prefix collides with another live token; actions are unavailable until one expires.</div>';
        }

        if (!a.denied && !a.approvedAt && !a.ambiguous && CAN_MUTATE_APPROVALS) {
          html += '<div class="actions">';
          html += '<button class="btn-approve" id="approve-' + esc(prefix) + '" onclick="approveToken(\\'' + esc(prefix) + '\\')"' + (pendingMutation ? ' disabled' : '') + '>' + (pendingMutation === 'approve' ? 'Approving...' : 'Approve') + '</button>';
          html += '<button class="btn-deny" id="deny-' + esc(prefix) + '" onclick="denyToken(\\'' + esc(prefix) + '\\')"' + (pendingMutation ? ' disabled' : '') + '>' + (pendingMutation === 'deny' ? 'Denying...' : 'Deny') + '</button>';
          html += '</div>';
        } else if (!a.denied && !a.approvedAt && !a.ambiguous) {
          html += '<div class="capability-notice" role="status">Admin approval required to change this request.</div>';
        }
        html += '</div>';
      }
      html += '</div>';

      content.innerHTML = html;
      restoreApprovalFocus(focusedControlId);
    }

    async function loadApprovals() {
      var loadVersion = ++approvalLoadVersion;
      try {
        var res = await authFetch(API + '/api/approvals');
        if (!res.ok) {
          var errorBody = null;
          try { errorBody = await res.json(); } catch { /* keep the HTTP status */ }
          throw new Error(errorBody && errorBody.error ? errorBody.error : 'HTTP ' + res.status);
        }
        var approvals = await res.json();
        if (loadVersion !== approvalLoadVersion) return false;
        if (!Array.isArray(approvals)) throw new Error('Invalid approvals response');
        cachedApprovals = approvals;
        renderApprovals(approvals);
        return true;
      } catch (err) {
        if (loadVersion !== approvalLoadVersion) return false;
        var hadApprovalFocus = captureApprovalFocus() !== null;
        document.getElementById('content').innerHTML = '<div id="approval-load-error" class="error" role="alert" tabindex="-1">Failed to load approvals: ' + esc(err.message) + '</div>';
        var errorNode = document.getElementById('approval-load-error');
        if (hadApprovalFocus && errorNode && typeof errorNode.focus === 'function') errorNode.focus();
        return false;
      }
    }

    function startPolling() {
      if (pollTimer) return;
      pollTimer = setInterval(loadApprovals, 5000);
    }
    // Initial load and recurring refresh use the same-origin HTTP API.
    loadApprovals();
    startPolling();
  </script>
</body>
</html>`;

// Handle incoming HTTP requests
function handleRequest(req, res) {
  // Host is browser-controlled request data. Reject untrusted or ambiguous
  // authorities before routing, authentication, or any filesystem/state work.
  if (!isTrustedDashboardHost(req)) {
    rejectForbidden(res);
    return;
  }
  // Reject ambiguous proxy chains before public login or auth accounting.
  if (getClientIp(req) === null) {
    rejectForbidden(res);
    return;
  }

  const url = new URL(req.url, 'http://localhost');
  const isApi = url.pathname.startsWith('/api/');

  // Apply security headers to all responses
  applySecurityHeaders(res, isApi);

  // Check auth on all routes (public paths handled inside requireAuth)
  if (!requireAuth(req, res)) return;

  // Login page (public, only served when token auth is enabled)
  if (url.pathname === '/login') {
    if (!TOKEN_AUTH_ENABLED) {
      res.writeHead(302, { 'Location': '/' });
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(loginHTML);
    return;
  }

  // API: auth status (public endpoint -- returns whether the request is authenticated)
  if (url.pathname === '/api/auth/status') {
    const bearer = extractBearerToken(req);
    const credentialIp = TOKEN_AUTH_ENABLED && bearer ? getClientIp(req) : null;
    if (credentialIp !== null && rejectRateLimited(credentialIp, res)) return;
    const bearerAuthed = bearer ? validateBearerToken(bearer) : false;
    if (credentialIp !== null && !bearerAuthed) recordAuthFailure(credentialIp);
    const cookieSessionId = extractDashboardCookie(req);
    const cookieAuthed = cookieSessionId ? validateDashboardSessionId(cookieSessionId) : false;
    const authenticated = !TOKEN_AUTH_ENABLED || bearerAuthed || cookieAuthed;
    const headers = { 'Content-Type': 'application/json' };
    if (TOKEN_AUTH_ENABLED && bearerAuthed) {
      // Mint a server-side session: the cookie holds the random session id, never the bearer value.
      headers['Set-Cookie'] = dashboardSessionCookie(createDashboardSession(), req, 1800);
    }
    res.writeHead(200, headers);
    res.end(JSON.stringify({
      authenticated,
      mode: TOKEN_AUTH_ENABLED ? 'token' : 'local',
      role: authenticated ? DASHBOARD_ROLE : null
    }));
    return;
  }

  if (url.pathname === '/api/auth/logout' && req.method === 'POST') {
    const cookieSessionId = extractDashboardCookie(req);
    if (cookieSessionId) {
      destroyDashboardSession(cookieSessionId); // server-side invalidation; replaying this id now fails
    }
    res.writeHead(204, {
      'Set-Cookie': dashboardSessionCookie('', req, 0),
      'Cache-Control': 'no-store'
    });
    res.end();
    return;
  }

  // Dashboard HTML (requires readonly)
  if (url.pathname === '/' || url.pathname === '/dashboard') {
    if (!requireRole(res, 'readonly')) return;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(dashboardHTML);
    return;
  }

  // Approvals HTML page (requires developer)
  if (url.pathname === '/approvals') {
    if (!requireRole(res, 'developer')) return;
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store, private'
    });
    res.end(approvalsHTML.replace('__APPROVAL_MUTATION_CAPABILITY__', JSON.stringify(hasRole('admin'))));
    return;
  }

  // API: session type counts (requires readonly)
  if (url.pathname === '/api/sessions/types') {
    if (!requireRole(res, 'readonly')) return;
    const counts = getSessionTypeCounts();
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store'
    });
    res.end(JSON.stringify(counts));
    return;
  }

  // API: list sessions (requires readonly)
  if (url.pathname === '/api/sessions') {
    if (!requireRole(res, 'readonly')) return;
    const filters = {};
    const statusParam = url.searchParams.get('status');
    const sinceParam = url.searchParams.get('since');
    const typeParam = url.searchParams.get('type');
    if (statusParam) filters.status = statusParam;
    if (sinceParam) filters.since = sinceParam;
    if (typeParam) filters.type = typeParam;
    const sessions = listSessions(Object.keys(filters).length ? filters : null);
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store'
    });
    res.end(JSON.stringify(sessions));
    return;
  }

  // API: list pending approvals (requires developer)
  if (url.pathname === '/api/approvals' && req.method === 'GET') {
    if (!requireRole(res, 'developer')) return;
    withApprovalStateLock('dashboard-list-approvals', () => readPendingApprovals())
      .then(result => {
        if (!result.acquired) throw new Error('Approval state lock unavailable');
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store'
        });
        res.end(JSON.stringify(result.value));
      })
      .catch(() => {
        if (res.writableEnded) return;
        res.writeHead(503, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store'
        });
        res.end(JSON.stringify({ error: 'Approval state unavailable' }));
      });
    return;
  }

  // API: deny by displayed prefix (requires admin). Resolves the unique
  // unexpired full token server-side; never accepts a capability token from the browser.
  if (url.pathname === '/api/approvals/deny' && req.method === 'POST') {
    if (!requireSameOrigin(req, res)) return;
    if (!requireRole(res, 'admin')) return;
    (async () => {
      try {
        const body = await readBody(req);
        let parsed;
        try { parsed = JSON.parse(body); } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid JSON body' }));
          return;
        }
        const prefix = sanitizeTokenPrefix(parsed && parsed.prefix);
        if (!prefix || prefix.length < 8 || prefix.length > 16) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid prefix (must be 8 to 16 hex characters)' }));
          return;
        }
        const result = await withApprovalStateLock('dashboard-deny-approval', () => {
          const resolved = resolveFullTokenForPrefix(prefix);
          if (resolved.error) return { error: resolved.error, status: resolved.status };
          if (denyTokenFull(resolved.token)) return { ok: true, prefix };
          const current = resolveFullTokenForPrefix(prefix);
          return { error: current.error || 'Failed to write denial', status: current.error ? current.status : 500 };
        });
        if (!result.acquired) {
          res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ error: 'Approval state unavailable' }));
          return;
        }
        if (result.value.ok) {
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ ok: true, prefix: result.value.prefix }));
        } else {
          res.writeHead(result.value.status || 500, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ error: result.value.error || 'Failed to write denial' }));
        }
      } catch (err) {
        if (res.writableEnded) return;
        const bodyError = err && err.message === 'Body too large';
        res.writeHead(bodyError ? 400 : 503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ error: bodyError ? err.message : 'Approval state unavailable' }));
      }
    })();
    return;
  }

  // API: approve a token by prefix via file ack. Requires admin.
  // Body: { "prefix": "<8+ hex>" } — matches SecurityManager.approveToken / writeFileApproval.
  if (url.pathname === '/api/approvals/approve' && req.method === 'POST') {
    if (!requireSameOrigin(req, res)) return;
    if (!requireRole(res, 'admin')) return;
    (async () => {
      try {
        const body = await readBody(req);
        let parsed;
        try { parsed = JSON.parse(body); } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid JSON body' }));
          return;
        }
        const prefix = sanitizeTokenPrefix(parsed && parsed.prefix);
        if (!prefix || prefix.length < 8 || prefix.length > 16) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid prefix (must be 8 to 16 hex characters)' }));
          return;
        }
        const result = await withApprovalStateLock('dashboard-approve-approval', () => {
          if (approveTokenPrefix(prefix)) return { ok: true, prefix };
          const current = resolveFullTokenForPrefix(prefix);
          return { error: current.error || 'Failed to write approval ack', status: current.error ? current.status : 500 };
        });
        if (!result.acquired) {
          res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ error: 'Approval state unavailable' }));
          return;
        }
        if (result.value.ok) {
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ ok: true, prefix: result.value.prefix }));
        } else {
          res.writeHead(result.value.status || 500, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ error: result.value.error || 'Failed to write approval ack' }));
        }
      } catch (err) {
        if (res.writableEnded) return;
        const bodyError = err && err.message === 'Body too large';
        res.writeHead(bodyError ? 400 : 503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ error: bodyError ? err.message : 'Approval state unavailable' }));
      }
    })();
    return;
  }

  // API: get replay events for a session (requires readonly)
  const replayMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/replay$/);
  if (replayMatch) {
    if (!requireRole(res, 'readonly')) return;
    const id = decodeSessionId(replayMatch[1]);

    if (!id) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid session ID' }));
      return;
    }
    const artifact = readJsonlArtifact(path.join(SESSIONS_DIR, id + '-replay.jsonl'));
    if (artifact.status !== 'valid') {
      res.writeHead(artifact.status === 'corrupt' ? 422 : artifact.status === 'absent' ? 404 : 503, { 'Content-Type': 'application/json' });
      const errorBody = { error: 'Replay artifact ' + artifact.status, sessionId: id, artifact: 'replay' };
      if (artifact.status === 'corrupt' && Number.isInteger(artifact.line) && artifact.line > 0) errorBody.line = artifact.line;
      res.end(JSON.stringify(errorBody));
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store'
    });
    res.end(JSON.stringify(artifact.events));
    return;
  }

  // API: get evidence events for a session (requires readonly)
  const evidenceMatch = url.pathname.match(/^\/api\/sessions\/([^/]+)\/evidence$/);
  if (evidenceMatch) {
    if (!requireRole(res, 'readonly')) return;
    const id = decodeSessionId(evidenceMatch[1]);
    if (!id) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid session ID' }));
      return;
    }
    const artifact = readJsonlArtifact(path.join(SESSIONS_DIR, id + '-evidence.jsonl'));
    if (artifact.status !== 'valid') {
      res.writeHead(artifact.status === 'corrupt' ? 422 : artifact.status === 'absent' ? 404 : 503, { 'Content-Type': 'application/json' });
      const errorBody = { error: 'Evidence artifact ' + artifact.status, sessionId: id, artifact: 'evidence' };
      if (artifact.status === 'corrupt' && Number.isInteger(artifact.line) && artifact.line > 0) errorBody.line = artifact.line;
      res.end(JSON.stringify(errorBody));
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store'
    });
    res.end(JSON.stringify(artifact.events));
    return;
  }

  // API: audit log entries (requires admin)
  if (url.pathname === '/api/audit' && req.method === 'GET') {
    if (!requireRole(res, 'admin')) return;
    const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '100', 10) || 100, 1), 1000);
    const offset = Math.max(parseInt(url.searchParams.get('offset') || '0', 10) || 0, 0);
    const entries = readAuditEntries(limit, offset);
    applySecurityHeaders(res, true);
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store'
    });
    res.end(JSON.stringify(entries));
    return;
  }

  // API: audit summary counts (requires admin)
  if (url.pathname === '/api/audit/summary' && req.method === 'GET') {
    if (!requireRole(res, 'admin')) return;
    const summary = getAuditSummary();
    applySecurityHeaders(res, true);
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store'
    });
    res.end(JSON.stringify(summary));
    return;
  }

  // 404 for everything else
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
}

// Export internals for testing
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    validateBearerToken,
    extractBearerToken,
    isRateLimited,
    recordAuthFailure,
    hasRole,
    ROLE_LEVEL,
    authFailures,
    SECURITY_HEADERS,
    API_SECURITY_HEADERS,
    TOKEN_AUTH_ENABLED,
    DASHBOARD_ROLE,
    handleRequest,
    readAuditEntries,
    getAuditSummary,
    parseHostAuthority,
    isDirectLoopbackAuthority,
    writeJsonAtomically,
    startDashboardServer
  };
}

// S9-11: 127.0.0.1 and ::1 (ipv6Only), IPv4-only with one log line where IPv6 loopback is absent; never crashes on that.
function startDashboardServer(o) {
  const server = http.createServer(handleRequest);
  return listenLoopback(server, { port: PORT, host: '127.0.0.1', tag: '[EVOKORE-DASHBOARD]', ...o }).then(handle => {
    DASHBOARD_LISTENER_PORT = handle.port;
    announceDashboard(handle);
    return { server, handle };
  });
}

// Loading this file starts the dashboard (also when require()d by a worker); `dashboardReady` resolves to { server, handle } so a caller can close it.
const dashboardReady = startDashboardServer();
dashboardReady.catch(err => {
  console.error('EVOKORE Dashboard failed to start: ' + (err && err.message ? err.message : err));
  process.exit(1);
});
if (typeof module !== 'undefined' && module.exports) module.exports.dashboardReady = dashboardReady;

function announceDashboard(handle) {
  console.log('EVOKORE Dashboard running at http://127.0.0.1:' + DASHBOARD_LISTENER_PORT);
  if (handle.secondary) console.log('EVOKORE Dashboard also listening at http://[::1]:' + DASHBOARD_LISTENER_PORT);
  console.log('Hook sessions directory: ' + SESSIONS_DIR);
  console.log('HTTP sessions directory: ' + SESSION_STORE_DIR);
  console.log('Approvals page: http://127.0.0.1:' + DASHBOARD_LISTENER_PORT + '/approvals');
  console.log('Approvals updates: HTTP polling (5s); approval WebSockets are disabled');
  if (TOKEN_AUTH_ENABLED) {
    console.log('Authentication: ENABLED (Bearer Token)');
    console.log('Role: ' + DASHBOARD_ROLE);
  } else {
    console.log('Authentication: DISABLED (local-only mode)');
    console.log('  WARNING: No authentication configured. Set EVOKORE_DASHBOARD_TOKEN to enable.');
    console.log('Role: ' + DASHBOARD_ROLE + ' (default for local-only mode)');
  }
  console.log('Press Ctrl+C to stop');
}
