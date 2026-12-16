# HTTP Deployment Guide

This guide covers deploying EVOKORE-MCP in HTTP mode using the MCP StreamableHTTP transport. It is intended for operators who need remote access, multi-client connections, or integration into existing HTTP infrastructure.

For basic setup and stdio mode, see [SETUP.md](./SETUP.md). For architecture details, see [ARCHITECTURE.md](./ARCHITECTURE.md).

## Overview

EVOKORE-MCP supports two mutually exclusive transport modes:

| Transport | Use case | Protocol |
|-----------|----------|----------|
| **stdio** (default) | Local AI client integration (Claude Code, Gemini CLI). The client spawns the server as a subprocess and communicates over stdin/stdout. | JSON-RPC over stdio |
| **HTTP** | Remote access, multi-client, server-to-server, and load-balanced deployments. The server listens on a configurable TCP port and clients connect over HTTP. | MCP StreamableHTTP (JSON-RPC over HTTP + SSE) |

**When to use HTTP mode:**

- Multiple clients need to connect to the same EVOKORE instance concurrently.
- The server runs on a remote host, container, or cloud VM.
- You need health check endpoints for load balancer integration.
- You want to front the server with a reverse proxy for TLS termination.
- Server-to-server integrations where stdio is impractical.

**When to stay on stdio:**

- Single-user local development with Claude Code or another AI client.
- The client manages the server lifecycle (spawn/kill).
- You do not need network-accessible endpoints.

Tools, resources, prompts, HITL approval, RBAC, rate limiting, webhooks, and plugins are available on both transports. One difference: in HTTP mode a `require_approval` token (native or proxied tool) is bound to the requesting owner (the verified JWT subject, or the MCP session when there is none), the MCP session, the tool and the exact arguments. Another tenant, or another session of the same tenant, must request its own token. Stdio approval behavior is unchanged. Tokens issued before this binding existed no longer validate in HTTP mode and must be requested again. Storage differences are described in [SETUP.md](./SETUP.md#http-state-ownership).

## Quick Start

### Prerequisites

- Node.js >= 20
- Lockfile dependencies are installed (`npm ci`) and the project is built (`npm run build`). A build does not install dependencies.
- `.env` is configured (see [SETUP.md](./SETUP.md))

### Start in HTTP mode

```bash
# Using the --http CLI flag
node dist/cli.js --http

# Using an environment variable
EVOKORE_HTTP_MODE=true node dist/cli.js
```

The server logs its listen address to stderr:

```
[EVOKORE-HTTP] Listening on http://127.0.0.1:3100
[EVOKORE] v3.2.0 Enterprise Router running on HTTP at http://127.0.0.1:3100 (tool discovery mode: dynamic)
```

`npm run build` also records the source commit, branch, and dirty flag in `dist/build-provenance.json`. At startup the server prints those fields to stderr. MCP initialize exposes them in `serverInfo.description`, and `proxy_server_status` returns the same structured `build` object even when no child server is connected. A build from a source archive without Git metadata reports `commit=unknown` and `dirty=true`; it does not claim an attested source revision.

### Verify with a health check

```bash
curl http://127.0.0.1:3100/health
# {"status":"ok","transport":"streamable-http"}
```

### Connect an MCP client

```typescript
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const transport = new StreamableHTTPClientTransport(
  new URL("http://127.0.0.1:3100/mcp")
);
const client = new Client({ name: "my-client", version: "1.0" });
await client.connect(transport);

const { tools } = await client.listTools();
console.log(`Connected. ${tools.length} tools available.`);
```

## Configuration

All HTTP-related settings are controlled via environment variables (set in `.env` or the shell):

| Variable | Default | Description |
|----------|---------|-------------|
| `EVOKORE_HTTP_MODE` | `false` | Set to `true` to start in HTTP mode. Alternatively, pass `--http` on the command line. |
| `EVOKORE_HTTP_PORT` | `3100` | TCP port to listen on. |
| `EVOKORE_HTTP_HOST` | `127.0.0.1` | Network interface to bind. Use `0.0.0.0` to accept connections from all interfaces. Binding a non-loopback address without `EVOKORE_AUTH_REQUIRED=true` logs a startup warning. |
| `EVOKORE_HTTP_ALLOWED_HOSTS` | (loopback only) | Comma-separated Host header values appended to the loopback allowlist (`127.0.0.1:PORT`, `localhost:PORT`, `[::1]:PORT`). Matched exactly. |
| `EVOKORE_HTTP_ALLOWED_ORIGINS` | (loopback only) | Comma-separated Origin header values appended to the loopback origin allowlist. A missing Origin is accepted. Any other Origin is rejected. |
| `EVOKORE_SESSION_TTL_MS` | `3600000` (1 hour) | Session time-to-live in milliseconds. Idle sessions are expired after this duration. |
| `EVOKORE_AUTH_REQUIRED` | `false` | Set to `true` to enforce Bearer token authentication on `/mcp`. |
| `EVOKORE_AUTH_MODE` | `static` | Authentication mode: `static` for a shared token, `jwt` for JWKS-based JWT validation. |
| `EVOKORE_AUTH_TOKEN` | (unset) | Static bearer token (used when `EVOKORE_AUTH_MODE=static`). Setting this, or `EVOKORE_OAUTH_JWKS_URI`, without `EVOKORE_AUTH_REQUIRED=true` logs a startup warning and does not enforce authentication. |
| `EVOKORE_OAUTH_ISSUER` | (unset) | Expected JWT `iss` claim (used when `EVOKORE_AUTH_MODE=jwt`). |
| `EVOKORE_OAUTH_AUDIENCE` | (unset) | Expected JWT `aud` claim (used when `EVOKORE_AUTH_MODE=jwt`). |
| `EVOKORE_OAUTH_JWKS_URI` | (unset) | URL of the JWKS endpoint for key fetching (used when `EVOKORE_AUTH_MODE=jwt`). |
| `EVOKORE_TENANT_SCOPING` | `false` | Set to `true` to store sessions under tenant-scoped directories. Session ownership checks still apply to HTTP sessions whenever `SessionIsolation` is enabled. |

### Bind semantics for `EVOKORE_HTTP_HOST`

The HTTP server (`src/dualLoopback.ts`) and the dashboard (`scripts/lib/dual-loopback.js`) use the same bind logic, kept in step by a parity test, so `localhost` and `::1` clients both work on hosts where `localhost` resolves to IPv6 first.

| `EVOKORE_HTTP_HOST` | Listeners |
|---------------------|-----------|
| `127.0.0.1` (default), `localhost` | Two: `127.0.0.1:PORT` and `[::1]:PORT` (IPv6-only socket, same port). The startup log adds `Also listening on http://[::1]:PORT`. A host with no IPv6 loopback (`EAFNOSUPPORT`, `EADDRNOTAVAIL`, `EPROTONOSUPPORT`) logs once and continues on IPv4 alone. With port `0` a port collision on one family retries the pair. `close()` closes both. |
| `::1` or `[::1]` | One: `[::1]:PORT` only, no IPv4 listener. This is deliberate: asking for IPv6 loopback gets exactly that. If the host has no IPv6 loopback, start fails with that error and **does not** fall back to IPv4. |
| any other host (`0.0.0.0`, `::`, a LAN address) | One listener, as before. The no-authentication warning below still applies. |

### Session ownership and expiry

Every request carrying an existing `mcp-session-id` is checked for both non-expired session state and tenant ownership before transport dispatch. JWT `sub` is the tenant owner; non-JWT callers use the default owner. An owner mismatch returns 404 without closing or deleting the owning tenant's live transport. The same owner check applies when a persisted session is reattached after restart.

An accepted request refreshes the session's in-memory TTL and LRU position. The existing periodic persistence interval carries that refreshed timestamp to the configured session store; a restart can reattach only a still-non-expired persisted session. Once expiry is observed, the transport and per-session MCP-server mappings are detached once, persisted state is deleted, and the request returns 404 without invoking an MCP handler.

Memory capacity eviction preserves a healthy session's live transport. Periodic expiry checks also cover sessions evicted from the cache: they re-read storage after accepted writes, preserve a peer's refresh or replacement, and conditionally delete only the current expired record. Transport cleanup runs again after those asynchronous checks complete. Storage errors retain retry bookkeeping until recovery; they do not turn an uncertain read into permission to delete the session.

If `SessionIsolation` is not configured by an embedding caller, the live transport map is the complete authority: existing mapped sessions are dispatched without TTL or tenant-state checks, while unmapped session IDs return 404.

### Recovery after graceful shutdown or a crash

The CLI uses file-backed HTTP sessions by default. Persistent file or Redis storage can recover the same session ID after a graceful restart or a crash, provided the record is present, unexpired, owned by the authenticated caller, and contains the saved HTTP initialization metadata. Recovery creates a fresh SDK transport through its public initialization handshake before accepting client requests. In-memory storage cannot recover across process restarts.

HTTP initialization is acknowledged only after its session record and initialization metadata are durable. Dynamic discovery activation is persisted before its successful response. Graceful shutdown flushes accepted session writes and closes transports without deleting the durable sessions; a failed flush is reported as a shutdown failure. A crash preserves acknowledged durable state, while changes that were never acknowledged may be absent. Periodic timestamp persistence means the recovered idle lifetime can be shorter than the lifetime of the previous process's cache.

Automatic next-step activation also persists its token-budget spend with the session. Restart or memory eviction does not reset that spend; deleting or expiring the session releases its accounting. Concurrent checks in one process recheck the current spend before adding an activation, and duplicate activation does not charge twice.

Existing cached sessions also consult durable storage before HTTP dispatch. Remote deletion or replacement invalidates the old local request generation; a newer persisted revision refreshes its authorization state. A signed JWT role claim remains the per-request role authority and can durably update the session role. Storage unavailability fails the request rather than allowing cached authorization to bypass the store. Concurrent writes can cause a fail-closed response that the client must retry.

Versionless legacy records are upgraded atomically without overwriting concurrent changes. This does not manufacture missing initialization metadata: older records without that metadata require a new client initialization. File-backed storage requires the native lock dependency on the host platform.

Embedding callers must provide a `VersionedSessionStore` with atomic `createIfAbsent`, `updateIfCurrent`, `deleteIfCurrent`, and `upgradeLegacyIfCurrent` operations. `SessionIsolation` rejects stores missing these methods before use; it does not fall back to unconditional writes or deletes. An adapter must implement actual backend transactions or compare-and-set operations, rather than wrap the legacy `set`/`delete` methods with a check followed by a separate write.

### Confined file reads (nav tools, session analytics)

`nav_get_map`, `nav_read_anchor` and the session-analytics replay reads share one confined reader (`src/confinedRead.ts`). The design is the same on Windows and Linux: a lexical gate runs before any filesystem call, then a link-by-link walk of the in-root input, then the real path and the opened descriptor are checked against the real allowed roots. Branches on the OS exist only where the mechanism differs (Windows path aliases, drive types and NT-namespace link targets).

- Link walk: for an input lexically inside a root, the reader follows each link component by hand with `lstat` and `readlink` only, and gates every link target (the same lexical gate as the input) BEFORE touching it. A link in the root whose target is a UNC share, a device or a pipe (including the `\??\UNC\` and `\??\pipe\` spellings Windows `readlink` returns) is refused with `OUTSIDE` without any filesystem call ever contacting the target. A relative target resolves against the real directory that holds the link, so a relative dangling link beneath an in-root link that leads outside is judged where it really points. At most 40 links are followed (more answers `UNAVAILABLE` or `OUTSIDE` by where the walk stands).
- Oracle-free errors: a missing path outside every allowed root answers like an existing one (`Path is outside the allowed roots`, code `OUTSIDE`). The same holds for an EACCES or EPERM beneath an in-root link that leads outside: only an anchor proven inside a real root may answer `Cannot access file` (`UNAVAILABLE`) or `File not found` (`ENOENT_IN_ROOT`); an anchor outside, or a walk that cannot be proven, answers `OUTSIDE`. Callers branch on `ConfinedReadError.code`, not on message text.
- Errors after the gate are not "absent": a locked file (a Windows sharing violation), a permission failure or a path beneath a regular file answers `Cannot access file` (code `UNAVAILABLE`), never `File not found`. The session-analytics tools return that as an error instead of reporting zero calls or zero evidence, in default (stdio) mode as well as in the explicit-roots (HTTP owner) mode. In default mode only the cases that are plainly "not a session" (`OUTSIDE`, `ENOENT_IN_ROOT`, `NOT_REGULAR`, `TOO_LARGE`, and `SENSITIVE`/`HARDLINK` with a warning on stderr) are skipped while listing; `UNAVAILABLE` and the rest fail the call.
- Case: comparison folds case only for Windows volumes (`pathKey`/`samePath`). On POSIX a differently cased spelling is a different path and is never lower-cased.
- Windows lexical refusals, before any fs call: UNC, device (`\\.\`), pipe and `GLOBALROOT` spellings (verbatim `\\?\X:\` is rewritten to `X:\` first), alternate data streams, and reserved device names (`CON`, `NUL`, `COM1`, `LPT1` and similar) in any segment. A path lexically inside an allowed root is still judged by its real path. An input outside the roots on a `DRIVE_REMOTE` drive is refused, and a failed drive-type lookup refuses.
- Hard links: a file with more than one link is refused with code `HARDLINK`, because a link can alias a file outside the roots. `EVOKORE_CONFINED_ALLOW_HARDLINKS=1` (or `true`/`yes`) opts in. A directly named file, and an evidence companion, that is multi-linked is refused (an error result). The session-analytics directory listings are the one exception: a multi-linked file found while listing is skipped with a warning on stderr (`session listing skipped a multi-linked file`) so that one linked file does not hide every other session.
- An explicit root whose real path differs from its own spelling (a symlink, a junction, an 8.3 short name) is refused with `ROOT_REDIRECTED`.
- Windows 8.3 short names: default roots (the checkout, the working directory, the sessions directories and the Claude projects directory) are matched by real path, so an 8.3 spelling of an in-root input reads. Explicit roots (HTTP owner storage) judge the input spelling lexically before any fs call, so an 8.3 spelling of an input there answers `OUTSIDE`, and an 8.3 spelling of the explicit root itself answers `ROOT_REDIRECTED`. On a volume with 8.3 generation off the spellings coincide and the 8.3 tests report a logged skip.
- Plugin reload (`PluginManager`) invalidates a plugin's transitive modules by every real form of the plugins directory (spelled, resolved, JS realpath and native realpath), so a symlinked or junctioned plugins directory reloads correctly.

Residual risks

- POSIX lexical gate: on POSIX the gate refuses only an embedded NUL. POSIX has no UNC, device-namespace or alternate-stream spelling, and a pseudo-filesystem path such as `/proc/self/root` or `/dev/fd/N` is judged by its real path and by the opened descriptor, not by its spelling. Pseudo-filesystem prefixes are not refused lexically.
- Outside spellings that alias in are not walked: only an input lexically inside a root is walked link by link. An input spelled outside every root (for example through the operator's own link to a root) is judged by its real path after `lstat`, and a failure on it answers `OUTSIDE`.
- Time of check to time of use: a link can be swapped between the walk, the real-path check and the open. The opened descriptor is verified against the real roots, and the open uses `O_NOFOLLOW` where the OS has it, which narrows but does not close the window for an attacker who can write inside a root.
- A junction that really resolves onto a UNC share is gated when it is read as a link target (a target that readlink reports as UNC or device is refused before any contact). A junction whose real path lands on a share by a route `readlink` does not report is judged only by its real path, after the OS has resolved it.
- POSIX automounts and pseudo-prefixes: the walk and realpath touch each component of an in-root path, so a path under an autofs mount point can trigger a mount on first access. The reader does not detect automounts.
- A mapped network drive that the operator names as an explicit root: not verified on a real mapped drive. The expected outcome is `ROOT_REDIRECTED` (the real path of such a root is its UNC form, which differs from its spelling), but this has not been exercised, so do not rely on it; keep roots on local, operator-owned volumes. A root spelled as a UNC admin share (`\\localhost\C$\...`) reads when input and root use the same spelling and answers `OUTSIDE` when the two spellings are mixed.
- A dangling in-root link whose target is inside a root answers `File not found` (`ENOENT_IN_ROOT`), which tells the caller that name exists as a link. A child beneath such a dangling link stays `Cannot access file`.
- Keep roots off automount points: a path under an autofs or other automount point can mount on first access, so resolving it can touch a remote filesystem and block.

### Host and Origin allowlist

Every new and reattached MCP session transport checks the `Host` header, and the `Origin` header when the client sends one, before a session id is issued. The default allowlist is the loopback authorities of the bound port: `127.0.0.1:PORT`, `localhost:PORT`, and `[::1]:PORT`, plus the same three as `http://` origins. A foreign `Host` or a present foreign `Origin` on `POST /mcp` returns HTTP 403 and no `mcp-session-id`. Clients that omit `Origin` are accepted when `Host` matches.

A reverse proxy that forwards the public `Host` (the Nginx example below sends `Host $host`) must add that exact value in `EVOKORE_HTTP_ALLOWED_HOSTS`, and the browser origin in `EVOKORE_HTTP_ALLOWED_ORIGINS`. Those lists do not trust `X-Forwarded-*`.

Binding `0.0.0.0`, `::`, or any other non-loopback address without `EVOKORE_AUTH_REQUIRED=true` logs `[EVOKORE-HTTP] Warning: binding <host> without authentication`. Setting `EVOKORE_AUTH_TOKEN` or `EVOKORE_OAUTH_JWKS_URI` while `EVOKORE_AUTH_REQUIRED` is not `true` logs an `[EVOKORE-AUTH] Warning` and still accepts requests that have no token.

### Example `.env` for HTTP mode

```bash
# Transport
EVOKORE_HTTP_MODE=true
EVOKORE_HTTP_PORT=3100
EVOKORE_HTTP_HOST=127.0.0.1

# Session management
EVOKORE_SESSION_TTL_MS=3600000

# Authentication (static token)
EVOKORE_AUTH_REQUIRED=true
EVOKORE_AUTH_TOKEN=my-secret-bearer-token

# Authentication (JWT -- alternative to static token)
# EVOKORE_AUTH_MODE=jwt
# EVOKORE_OAUTH_ISSUER=https://auth.example.com/
# EVOKORE_OAUTH_AUDIENCE=evokore-mcp
# EVOKORE_OAUTH_JWKS_URI=https://auth.example.com/.well-known/jwks.json
```

## Routes

The HTTP server exposes two path prefixes:

### `GET /health`

Health check endpoint for load balancers and monitoring. Always bypasses authentication.

**Response:**

```json
{"status": "ok", "transport": "streamable-http"}
```

Returns HTTP 200 when the server is accepting connections.

### `POST /mcp` -- Initialize a session or send a JSON-RPC message

All MCP communication flows through this endpoint.

**Without `mcp-session-id` header:** Creates a new session. The response includes an `mcp-session-id` header that the client must include in all subsequent requests. Only `POST` is accepted for session initialization.

**With `mcp-session-id` header:** Routes the JSON-RPC message to the existing session's transport.

**Example -- listing tools:**

```bash
# Initialize a session (the SDK handles this automatically)
curl -X POST http://127.0.0.1:3100/mcp \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"curl","version":"1.0"}},"id":1}'
```

The response headers will include `mcp-session-id: <uuid>`. Use that UUID in subsequent requests:

```bash
curl -X POST http://127.0.0.1:3100/mcp \
  -H "Content-Type: application/json" \
  -H "mcp-session-id: <uuid-from-above>" \
  -d '{"jsonrpc":"2.0","method":"tools/list","id":2}'
```

### `GET /mcp` -- SSE notification stream

Used by the MCP SDK for server-initiated notifications (e.g., `tools/list_changed`). Requires a valid `mcp-session-id` header.

### `DELETE /mcp` -- Terminate a session

Closes the transport and destroys session state. Requires a valid `mcp-session-id` header.

### Unknown paths

Any request to a path other than `/health` or `/mcp` receives a 404 JSON response:

```json
{"error": "Not found"}
```

### Unknown session IDs

If a request includes an `mcp-session-id` header that does not match an active or recoverable persisted session (for example, after expiry or restart with in-memory storage), the server returns HTTP 404:

```json
{"error": "Session not found"}
```

The client should re-initialize by sending a `POST /mcp` without the session header.

### Stored-session failures

Malformed persisted session records are retained unchanged and return HTTP 500 with JSON-RPC error `-32003`, message `Stored session is corrupt`, and bounded `data: { kind: "corrupt", operation, retryable: false }`. Transient backend failures return HTTP 503 with `-32002`, `Session store unavailable`, `retryable: true`, and `Retry-After: 1`. Backend paths, connection details, record bytes and exception causes are not returned. Missing, expired or foreign sessions remain 404.

File-store reads without a tenant select only the flat namespace; they never scan or delete other tenants' directories. Maintenance refuses malformed records and uses conditional record identity rather than deleting a raced replacement. Explicit Redis selection refuses startup if its dependency cannot load instead of silently switching to file storage. Network connections are still lazy, so successful process startup is not a Redis connectivity receipt.

## Session Lifecycle

Each client connection gets an isolated session with its own state. Sessions are identified by a UUID assigned during initialization.

### Creation

A session is created when a client sends its first `POST /mcp` request without an `mcp-session-id` header. The server:

1. Creates a new `StreamableHTTPServerTransport` with a generated UUID.
2. Connects the transport to the MCP server instance.
3. Creates an isolated `SessionState` via `SessionIsolation`, which includes:
   - Activated tools set (for dynamic discovery mode)
   - RBAC role (inherited from the auth token's `role` claim, or from `EVOKORE_ROLE`)
   - Per-tool rate limit counters
   - Arbitrary metadata map
4. Returns the session UUID in the `mcp-session-id` response header.

### Access and activity tracking

Every time a session is accessed (via `getSession()`), its `lastAccessedAt` timestamp is updated. This sliding window determines expiry.

### Expiry

Sessions that have not been accessed within the TTL window are considered expired. Expired sessions are cleaned up:

- **On access:** If a client sends a request with an expired session ID, the session is removed and a 404 is returned.
- **Periodic cleanup:** A background interval (every 60 seconds) runs `cleanExpired()` to remove stale sessions and close their associated transports. This interval uses `unref()` so it does not prevent Node.js process exit.
- **On capacity pressure:** When the session pool reaches `maxSessions` (default: 100), expired sessions are cleaned first, then the least-recently-accessed session is evicted (LRU).

### Orphaned transport pruning

When `cleanExpired()` removes sessions, the HTTP server also prunes any transports that no longer have a corresponding session. This prevents unbounded accumulation of open SSE connections and stale rate limit counters for sessions that expired without an explicit close.

### Destruction

An authorized `DELETE /mcp` removes durable and in-memory state before it is acknowledged. An empty or unsupported `mcp-protocol-version` is rejected before mutation; an omitted header retains SDK compatibility. A storage failure preserves the session for a retry rather than pretending deletion succeeded.

Transport closure detaches local state; graceful server shutdown first persists recoverable sessions. Shutdown, expiry, LRU eviction and explicit DELETE are not interchangeable durable operations. Expired or explicitly deleted records cannot be recovered. See the recovery requirements above for tenant, expiry, initialization and generation fencing.

### Session state contents

Each session holds:

| Field | Type | Description |
|-------|------|-------------|
| `sessionId` | `string` | UUID identifying the session. |
| `createdAt` | `number` | Epoch timestamp of creation. |
| `lastAccessedAt` | `number` | Epoch timestamp of last access (sliding TTL). |
| `activatedTools` | `Set<string>` | Tool names activated for this session in dynamic discovery mode. |
| `role` | `string \| null` | RBAC role for permission checks, or null for flat permissions. |
| `rateLimitCounters` | `Map` | Per-tool token bucket state for rate limiting. |
| `metadata` | `Map` | Arbitrary key-value metadata for integrations. |

## Authentication

EVOKORE supports two authentication modes for HTTP transport. Both protect the `/mcp` endpoint while leaving `/health` unauthenticated.

### Static token mode (default)

Simple shared-secret authentication suitable for internal deployments:

```bash
EVOKORE_AUTH_REQUIRED=true
EVOKORE_AUTH_TOKEN=your-secret-token
```

Clients include the token in every request:

```
Authorization: Bearer your-secret-token
```

The token is compared using `crypto.timingSafeEqual` to prevent timing attacks.

### JWT mode with JWKS

For production deployments with an identity provider (Auth0, Keycloak, Okta, etc.):

```bash
EVOKORE_AUTH_REQUIRED=true
EVOKORE_AUTH_MODE=jwt
EVOKORE_OAUTH_ISSUER=https://auth.example.com/
EVOKORE_OAUTH_AUDIENCE=evokore-mcp
EVOKORE_OAUTH_JWKS_URI=https://auth.example.com/.well-known/jwks.json
```

The server validates incoming JWTs against the remote JWKS endpoint, checking:

- Signature validity (using keys from the JWKS endpoint)
- `iss` (issuer) claim matches `EVOKORE_OAUTH_ISSUER`
- `aud` (audience) claim matches `EVOKORE_OAUTH_AUDIENCE`
- Token expiry (`exp` claim)

**Role passthrough:** In JWT mode, the payload must contain a top-level string `role` matching one of `admin`, `developer`, or `readonly`. A missing, non-string, or unsupported role is rejected with HTTP 403 before session creation. Valid roles are passed through to the session's RBAC role for per-client permission scoping.

### Authentication error responses

Requests with missing or invalid credentials return HTTP 401 with a JSON-RPC error body:

```json
{
  "jsonrpc": "2.0",
  "error": {
    "code": -32001,
    "message": "Unauthorized",
    "data": {"detail": "Missing or invalid Authorization header. Expected: Bearer <token>"}
  },
  "id": null
}
```

The 401 response includes a `WWW-Authenticate: Bearer realm="evokore-mcp"` header per RFC 6750. A cryptographically valid JWT with a missing, non-string, or unsupported role returns HTTP 403 with the same JSON-RPC shape and `"message": "Forbidden"`; it does not include a bearer challenge because authentication succeeded but authorization failed.

## TLS Termination

EVOKORE-MCP serves plain HTTP. For production deployments, place it behind a reverse proxy that handles TLS termination.

### Nginx

```nginx
server {
    listen 443 ssl http2;
    server_name mcp.example.com;

    ssl_certificate     /etc/ssl/certs/mcp.example.com.pem;
    ssl_certificate_key /etc/ssl/private/mcp.example.com.key;

    # Required for SSE streaming
    proxy_buffering off;
    proxy_cache off;

    # Timeouts for long-lived SSE connections
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;

    location / {
        proxy_pass http://127.0.0.1:3100;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # Required for SSE
        proxy_set_header Connection '';
        chunked_transfer_encoding on;
    }

}
```

Key points for nginx:

- `proxy_buffering off` is required so SSE events are forwarded immediately.
- `proxy_read_timeout` should be at least as long as the session TTL (default 1 hour).
- `proxy_http_version 1.1` is required for chunked transfer encoding.
- This proxy example covers MCP HTTP/SSE. Approval WebSockets are unsupported: `/ws/approvals` on the MCP `HttpServer` listener receives a fixed generic 403, while the separate `scripts/dashboard.js` UI listener has no upgrade route and returns HTTP 404 to an attempted handshake.
- `proxy_set_header Host $host` forwards `mcp.example.com`. HTTP mode rejects that Host unless `EVOKORE_HTTP_ALLOWED_HOSTS` includes it exactly, and rejects a browser `Origin: https://mcp.example.com` unless `EVOKORE_HTTP_ALLOWED_ORIGINS` includes that exact origin.

### Caddy

```
mcp.example.com {
    reverse_proxy 127.0.0.1:3100 {
        # Disable buffering for SSE
        flush_interval -1
    }
}
```

Caddy's `flush_interval -1` setting ensures SSE events are forwarded without buffering. Approval WebSockets are unsupported: `/ws/approvals` on the MCP `HttpServer` listener receives a fixed generic 403, while the separate `scripts/dashboard.js` UI listener has no upgrade route and returns HTTP 404 to an attempted handshake. These snippets document proxy configuration; they are not evidence of a deployed Nginx or Caddy instance.
Caddy handles TLS certificates automatically via Let's Encrypt.

The browser approvals page uses five-second HTTP polling and the existing HTTP approve/deny APIs. Before any dashboard route or authentication check runs, the dashboard validates `Host`: with `EVOKORE_DASHBOARD_PUBLIC_ORIGIN` unset, direct access accepts only `localhost` or `127.0.0.1` on the actual listener port. A nonempty origin setting switches to proxy mode, which accepts only the configured public hostname and effective port. A malformed nonempty setting trusts no Host, including loopback. Other, duplicate, and malformed Host authorities receive a generic 403, including on approval reads. It does not trust `X-Forwarded-*` headers for Host or origin policy. Approve and deny POSTs additionally require an exact same-origin `Origin` before reading the body or writing approval state; missing, malformed, or mismatched origins receive a generic 403.

For a dashboard behind a TLS-terminating proxy, set `EVOKORE_DASHBOARD_PUBLIC_ORIGIN` to the browser-visible origin (scheme, host, optional port only). Preserve the incoming public Host authority, including any configured port. Route only that hostname and reject unmatched names in the proxy's default vhost. Do not rewrite Host to loopback or a fixed trusted public hostname, because doing so hides the authority the browser sent. Nginx should use an exact `server_name`, rejecting `default_server` and original authority (`proxy_set_header Host $http_host`); Caddy should use an exact hostname and leave Host unchanged. These are configuration requirements, not proof of a deployed proxy. MCP HTTP supports the configured static Bearer token or accepted JWT.

For per-client dashboard authentication limits behind a proxy, explicitly set `EVOKORE_DASHBOARD_TRUSTED_PROXIES` to its numeric IPs or CIDRs. The proxy must overwrite `X-Forwarded-For`; never accept arbitrary client forwarding headers unchanged. The dashboard walks the single bounded chain right-to-left to the first untrusted client. Without this setting the socket peer remains the identity. Missing/duplicate/invalid chains from trusted peers return 403 before creating a failure bucket; bearer-login and protected routes share the same limiter. This does not change Host or Origin authorization.

### Important notes

- Always bind EVOKORE to loopback (`127.0.0.1`, the default) when running behind a reverse proxy. Only the proxy should be publicly accessible.
- If you set `EVOKORE_HTTP_HOST=0.0.0.0` without a reverse proxy, the MCP endpoint is exposed on all network interfaces without TLS. Startup logs a warning when that bind has no authentication. This is only acceptable in fully trusted networks, and the Host allowlist still rejects any Host other than the loopback authorities unless `EVOKORE_HTTP_ALLOWED_HOSTS` lists the name clients send.

## Multi-Client Usage

HTTP mode is designed for concurrent multi-client access. Each client gets a fully isolated session.

### Isolation guarantees

- **Tool activation:** In dynamic discovery mode, each session has its own set of activated tools. One client's `discover_tools` calls do not affect another client's tool list.
- **Rate limiting:** Per-tool rate limit counters are stored per-session. One client cannot exhaust another client's rate limit quota.
- **RBAC roles:** Each session can have a different role. With JWT auth, the role is derived from the token's `role` claim, so different clients can have different permission levels.
- **Metadata:** Each session has an independent metadata map for custom integrations.

### Capacity limits

The session pool defaults to a maximum of 100 concurrent sessions. When this limit is reached:

1. Expired sessions are cleaned up first.
2. If still at capacity, the least-recently-accessed session is evicted (LRU eviction).

There is currently no configurable override for the max session count beyond changing the source default.

### Example: multiple clients

```bash
# Client A connects
curl -X POST http://127.0.0.1:3100/mcp \
  -H "Authorization: Bearer token-a" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"initialize","params":{...},"id":1}'
# Returns mcp-session-id: aaa-111

# Client B connects (independently)
curl -X POST http://127.0.0.1:3100/mcp \
  -H "Authorization: Bearer token-b" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"initialize","params":{...},"id":1}'
# Returns mcp-session-id: bbb-222

# Both sessions are fully independent
```

## Monitoring

### Health endpoint

The `GET /health` endpoint is always available (no authentication required) and returns:

```json
{"status": "ok", "transport": "streamable-http"}
```

This is suitable for:

- Load balancer health probes (AWS ALB, nginx upstream checks, Kubernetes liveness probes)
- Uptime monitoring (Pingdom, UptimeRobot, etc.)
- Smoke tests in CI/CD pipelines

### Server status resource

Connected MCP clients can read the `evokore://server/status` resource for detailed runtime information:

```json
{
  "version": "3.2.0",
  "discoveryMode": "dynamic",
  "skillCount": 8,
  "childServers": []
}
```

### Webhook events

If webhooks are configured (`EVOKORE_WEBHOOKS_ENABLED=true`), the server emits `session_start` and `session_end` events that include the transport type (`"http"`). These can be forwarded to monitoring dashboards or alerting systems.

### Stderr logging

The HTTP server logs lifecycle events to stderr with the `[EVOKORE-HTTP]` prefix:

```
[EVOKORE-HTTP] Listening on http://127.0.0.1:3100
[EVOKORE-HTTP] Session initialized: 550e8400-e29b-41d4-a716-446655440000
[EVOKORE-HTTP] Session closed: 550e8400-e29b-41d4-a716-446655440000
[EVOKORE-HTTP] Error closing orphaned transport for expired session ...: ...
[EVOKORE-HTTP] Server stopped.
```

Redirect stderr to a log file or log aggregator for persistent monitoring:

```bash
node dist/cli.js --http 2>> /var/log/evokore-mcp.log
```

## Production Checklist

Before deploying EVOKORE-MCP in HTTP mode to production:

### Security

- [ ] **Enable authentication.** Set `EVOKORE_AUTH_REQUIRED=true` with either a static token or JWT/JWKS validation. Never expose `/mcp` without auth in a network-accessible deployment.
- [ ] **Use TLS.** Place the server behind a reverse proxy (nginx, Caddy, cloud load balancer) that terminates TLS. EVOKORE serves plain HTTP only.
- [ ] **Bind to loopback.** Keep `EVOKORE_HTTP_HOST=127.0.0.1` (the default) so only the reverse proxy can reach the server.
- [ ] **Rotate tokens.** For static token auth, rotate `EVOKORE_AUTH_TOKEN` periodically. For JWT auth, ensure your identity provider rotates signing keys via JWKS.
- [ ] **Review RBAC.** Set `EVOKORE_ROLE` or use JWT role claims to restrict tool access per client. See `permissions.yml` for role definitions.
- [ ] **Review HITL permissions.** Ensure `require_approval` tools in `permissions.yml` are appropriate for the deployment context.

### Resource limits

- [ ] **Session TTL.** Set `EVOKORE_SESSION_TTL_MS` to an appropriate value. The default (1 hour) is suitable for interactive use; reduce it for high-throughput automated clients.
- [ ] **Session capacity.** The default max of 100 concurrent sessions is suitable for most deployments. Monitor for LRU eviction if running at high concurrency.
- [ ] **Rate limiting.** Configure per-server and per-tool rate limits in `mcp.config.json` to protect child servers from abuse.
- [ ] **Child server boot timeout.** Set `EVOKORE_CHILD_SERVER_BOOT_TIMEOUT_MS` (default 15000) appropriately if child servers are slow to start.

### Reliability

- [ ] **Graceful shutdown.** One idempotent shutdown (`src/gracefulShutdown.ts`) runs for stdio, HTTP and the voice sidecar: `session_end`, worker/fleet/proxy-child teardown, HTTP listener stop (sessions persisted), exporters, session store disconnect, then exit 0 after the stderr line `[EVOKORE] shutdown complete (reason=...)`. A second trigger joins the first; a teardown that hangs is force-exited with code 1 after 10 s. Ensure your process manager uses a trigger from the table below.

  | Platform | Triggers |
  | --- | --- |
  | Linux / macOS | `SIGTERM`, `SIGINT`, `SIGHUP` (systemd, Docker, Kubernetes send `SIGTERM`) |
  | Windows | `SIGINT` / `SIGBREAK` (Ctrl+C / Ctrl+Break to the console or process group), `SIGHUP` (console close). Node cannot deliver `SIGTERM` on Windows: `child.kill('SIGTERM')` force-terminates the process, skips the shutdown and persists nothing. |
  | Both | IPC: spawn with an `'ipc'` stdio slot and `child.send({ type: 'evokore:shutdown' })`. The channel is unref'd so it never keeps the server alive; losing the parent (`disconnect`) shuts an HTTP server down. |
  | Both (opt-in) | `EVOKORE_SHUTDOWN_ON_STDIN_CLOSE=true`: closing stdin shuts an HTTP server (or the voice sidecar) down. The installer resumes stdin to observe EOF, which discards any bytes a parent writes to it; never the default (a stdio server always stops when its stdin or transport closes). |
  | Both (opt-in) | `EVOKORE_ADMIN_SHUTDOWN_TOKEN` (>= 16 characters, loopback bind only): `POST /admin/shutdown` from a loopback peer with `Authorization: Bearer <token>` or `X-Evokore-Admin-Token`. Returns 202, then shuts down; with no token the route does not exist. |

  Fleet agents and proxied child servers, and everything they spawn, die with the server, by one mechanism on both OSes. Each agent and each proxied child (`src/ContainedStdioTransport.ts`) runs under `SandboxProcessSupervisor`. On Windows it is assigned to its own Job Object (`KILL_ON_JOB_CLOSE`) before the server starts, so powershell, `cmd`/`npx` shims and `uvx` launchers are born inside it; with no Job available a proxied child is refused rather than started uncontained. On POSIX the supervisor leads a process group that is SIGKILLed. A proxied child is stopped by closing its stdin, then (after a 1.5 s grace per phase, inside the 4.5 s per-child bound) SIGTERM to the group on POSIX, then a kill of the whole tree, so a grandchild that ignores EOF is still reaped. A crashed or killed server takes its agents and proxied children with it: on Windows the OS closes the Job handle, on POSIX the supervisor sees its IPC `disconnect` (the same effect as `PR_SET_PDEATHSIG`, which Node cannot set) and group-kills. Known limits: the POSIX crash path depends on the supervisor running, so a supervisor that is SIGSTOPped or stuck in a synchronous loop at that moment does not react until it resumes; the Windows crash path has no such dependency. A fleet payload that fails to start is only visible as an early exit (the supervisor has no start acknowledgment for fleet payloads; proxied children do acknowledge).
- [ ] **Health checks.** Configure your load balancer to probe `GET /health`. The endpoint returns 200 when the server is accepting connections.
- [ ] **Proxy buffering.** Disable response buffering in your reverse proxy so SSE events are delivered immediately.
- [ ] **Connection timeouts.** Set reverse proxy read timeouts to at least the session TTL to avoid premature SSE disconnects.
- [ ] **Process supervision.** Run under a process manager (systemd, pm2, Docker restart policy) to automatically restart on crashes.

### Logging and observability

- [ ] **Capture stderr.** Route stderr to a persistent log destination. All lifecycle and error messages use the `[EVOKORE-HTTP]` prefix.
- [ ] **Webhook integration.** Enable `EVOKORE_WEBHOOKS_ENABLED=true` and configure webhook endpoints in `mcp.config.json` for event-driven monitoring.
- [ ] **Dashboard.** Use `node scripts/dashboard.js` on a management host to view session replays and evidence timelines.

### Deployment examples

**systemd unit file:**

```ini
[Unit]
Description=EVOKORE-MCP HTTP Server
After=network.target

[Service]
Type=simple
User=evokore
WorkingDirectory=/opt/evokore-mcp
ExecStart=/usr/bin/node dist/cli.js --http
Environment=EVOKORE_HTTP_HOST=127.0.0.1
Environment=EVOKORE_HTTP_PORT=3100
Environment=EVOKORE_AUTH_REQUIRED=true
EnvironmentFile=/opt/evokore-mcp/.env
Restart=on-failure
RestartSec=5
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
```

**Docker Compose:**

```yaml
services:
  evokore-mcp:
    build: .
    command: ["node", "dist/cli.js", "--http"]
    ports:
      - "127.0.0.1:3100:3100"
    environment:
      - EVOKORE_HTTP_MODE=true
      - EVOKORE_HTTP_HOST=0.0.0.0
      - EVOKORE_HTTP_PORT=3100
      - EVOKORE_AUTH_REQUIRED=true
    env_file:
      - .env
    restart: unless-stopped
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:3100/health"]
      interval: 30s
      timeout: 5s
      retries: 3
```

Note: In the Docker Compose example, `EVOKORE_HTTP_HOST=0.0.0.0` is set because Docker networking requires the container to listen on all interfaces. The `ports` mapping restricts external access to loopback on the host.

## Related Documentation

- [SETUP.md](./SETUP.md) -- General setup, env vars, client registration
- [SETUP.md - HTTP server mode](./SETUP.md#http-server-mode) -- Quick-start HTTP section
- [SETUP.md - HTTP transport authentication](./SETUP.md#http-transport-authentication) -- Auth configuration
- [ARCHITECTURE.md](./ARCHITECTURE.md) -- Runtime architecture and module breakdown
- [TOOLS_AND_DISCOVERY.md](./TOOLS_AND_DISCOVERY.md) -- Tool discovery modes
