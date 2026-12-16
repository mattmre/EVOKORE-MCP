// @AI:NAV[SEC:imports] Import declarations
import http from "http";
import { preserveMcpResponseFraming } from "./httpMcpFraming";
import { URL } from "url";
import { randomUUID, timingSafeEqual } from "crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { SessionIsolation } from "./SessionIsolation";
import { isSessionStoreError, sessionStoreErrorMetadata } from "./SessionStore";
import { InitializeRequestSchema, SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/sdk/types.js";
import { HTTP_INITIALIZE_METADATA, initializeRecoveredTransport } from "./recoveredHttpTransport";
import { SecurityManager } from "./SecurityManager";
import { WebhookManager } from "./WebhookManager";
import { AuditLog } from "./AuditLog";
import { TelemetryManager } from "./TelemetryManager";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { requestAuthInfo } from "./requestAuthorization";
import { listenLoopback, closeServer, isLoopbackHost as isLoopbackBind, LOOPBACK_V6, type LoopbackHandle } from "./dualLoopback"; // one loopback classifier for the bind and the security checks
import {
// @AI:NAV[END:imports]
  authenticateRequest,
  sendUnauthorizedResponse,
  isPublicPath,
  MalformedRequestUrlError,
  AuthConfig,
} from "./auth/OAuthProvider";

const DEFAULT_HTTP_PORT = 3100;
const DEFAULT_HTTP_HOST = "127.0.0.1";

function csvEnv(value: string | undefined): string[] {
  if (!value) return [];
  return value.split(",").map((part) => part.trim()).filter((part) => part.length > 0);
}

function normalizeBindHost(host: string): string {
  return host.trim().replace(/^\[|\]$/g, "").toLowerCase();
}

function isWildcardBind(host: string): boolean {
  const normalized = normalizeBindHost(host);
  return normalized === "0.0.0.0" || normalized === "::";
}

function bracketedHost(host: string): string {
  const trimmed = host.trim();
  if (trimmed.startsWith("[")) return trimmed;
  if (trimmed.includes(":")) return `[${trimmed}]`;
  return trimmed;
}

// @AI:NAV[SEC:interface-httpserveroptions] interface HttpServerOptions
export interface HttpServerOptions {
  port?: number;
  host?: string;
  sessionIsolation?: SessionIsolation;
  securityManager?: SecurityManager;
  authConfig?: AuthConfig;
  webhookManager?: WebhookManager;
  auditLog?: AuditLog;
  telemetryManager?: TelemetryManager;
  /**
   * Factory for a new MCP Server per HTTP session. Required for concurrent
   * clients: the MCP SDK Protocol allows only one transport per Server.
   * When omitted, falls back to the shared constructor server (single-client only).
   */
  createMcpServer?: () => Server;
  /** Opt-in `POST /admin/shutdown` (loopback peer + token >= 16 chars, loopback bind only). */
  adminShutdown?: { token: string; trigger: (reason: string) => void };
}
// @AI:NAV[END:interface-httpserveroptions]

/**
 * Wraps an MCP Server instance behind a Node.js HTTP server using
 * StreamableHTTPServerTransport from the MCP SDK.
 *
 * Each incoming session gets its own transport instance so multiple
 * clients can connect concurrently. A lightweight /health endpoint
 * is provided for load-balancer probes.
 */
// @AI:NAV[SEC:class-httpserver] class HttpServer
export class HttpServer {
  private httpServer: http.Server | null = null;
  private loopback: LoopbackHandle | null = null;
  private mcpServer: Server;
  private createMcpServer: () => Server;
  private port: number;
  private host: string;
  private transports: Map<string, StreamableHTTPServerTransport> = new Map();
  /** Per-session Server instances (when factory used) for close cleanup. */
  private sessionMcpServers: Map<string, Server> = new Map();
  /** Serialize reattachment so one persisted session gets one live transport. */
  private reattachingSessions: Map<string, Promise<StreamableHTTPServerTransport | null>> = new Map();
  private sessionIsolation: SessionIsolation | null;
  private securityManager: SecurityManager | null;
  private authConfig: AuthConfig | null;
  private webhookManager: WebhookManager | null;
  private auditLog: AuditLog;
  private telemetryManager: TelemetryManager | null;
  private readonly instanceId = randomUUID();
  private cleanupInterval: ReturnType<typeof setInterval> | null = null;
  private persistInterval: ReturnType<typeof setInterval> | null = null;
  private adminShutdown: { token: string; trigger: (reason: string) => void } | null;

  constructor(mcpServer: Server, options?: HttpServerOptions) {
    this.mcpServer = mcpServer;
    this.createMcpServer = options?.createMcpServer ?? (() => mcpServer);
    const envPort = Number(process.env.EVOKORE_HTTP_PORT);
    this.port = options?.port ?? (process.env.EVOKORE_HTTP_PORT?.trim() && Number.isInteger(envPort) && envPort >= 0 && envPort <= 65535 ? envPort : DEFAULT_HTTP_PORT);
    this.host = options?.host ?? process.env.EVOKORE_HTTP_HOST ?? DEFAULT_HTTP_HOST;
    this.sessionIsolation = options?.sessionIsolation ?? null;
    this.securityManager = options?.securityManager ?? null;
    this.authConfig = options?.authConfig ?? null;
    this.webhookManager = options?.webhookManager ?? null;
    this.auditLog = options?.auditLog ?? AuditLog.getInstance();
    this.telemetryManager = options?.telemetryManager ?? null;
    // Only honoured on a loopback bind and with a token long enough to resist guessing.
    const admin = options?.adminShutdown;
    this.adminShutdown = admin && admin.token.length >= 16 && isLoopbackBind(this.host) ? admin : null;
  }

  /**
   * Returns the SessionIsolation instance, if one was provided.
   */
  getSessionIsolation(): SessionIsolation | null {
    return this.sessionIsolation;
  }

  /**
   * Returns the AuthConfig instance, if one was provided.
   */
  getAuthConfig(): AuthConfig | null {
    return this.authConfig;
  }

  /**
   * Remove one transport and its per-session MCP server as one synchronous
   * ownership claim. The expected transport guard makes close callbacks and
   * concurrent expiry cleanup idempotent.
   */
  private detachSessionMappings(
    sessionId: string,
    expectedTransport?: StreamableHTTPServerTransport,
  ): boolean {
    const currentTransport = this.transports.get(sessionId);
    if (!currentTransport || (expectedTransport && currentTransport !== expectedTransport)) {
      return false;
    }
    this.transports.delete(sessionId);
    this.sessionMcpServers.delete(sessionId);
    return true;
  }

  private async detachStaleSession(
    sessionId: string,
    access: "expired" | "missing",
  ): Promise<void> {
    const staleTransport = this.transports.get(sessionId);
    if (!staleTransport || !this.detachSessionMappings(sessionId, staleTransport)) {
      return;
    }
    if (access === "missing") {
      this.sessionIsolation?.destroySession(sessionId);
    }
    await staleTransport.close().catch(() => {});
  }

  private rejectUnsupportedProtocol(req: http.IncomingMessage, res: http.ServerResponse): boolean {
    const raw = req.headers["mcp-protocol-version"];
    const version = Array.isArray(raw) ? raw[0] : raw;
    if (version === undefined || SUPPORTED_PROTOCOL_VERSIONS.includes(version)) return false;
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Unsupported protocol version: " + version }));
    return true;
  }

  /**
   * SDK 1.31+ closes the transport after DELETE even when the callback throws.
   * Finish the durable delete first. Typed failures reach the request guard and leave
   * the transport in place so the same authorized caller can retry.
   */
  private async finishDurableDelete(
    sessionId: string,
    guard?: { isCurrent: () => boolean },
  ): Promise<void> {
    await this.sessionIsolation?.destroySessionDurably(sessionId, guard);
  }

  private fenceTransportMessages(transport: StreamableHTTPServerTransport, sessionId: string): void {
    const request = this.sessionIsolation?.captureSessionRequest(sessionId);
    if (!request) return;
    const receive = transport.onmessage;
    const close = transport.onclose;
    transport.onmessage = (message, extra) => {
      if (!request.isCurrent()) {
        if ("id" in message) void transport.send({ jsonrpc: "2.0", id: message.id, error: { code: -32001, message: "Session not found" } }).catch(() => {});
        return;
      }
      receive?.(message, extra);
    };
    transport.onclose = () => { request.release(); close?.(); };
  }

  private async reattachSession(
    sessionId: string,
    roleOverride?: string,
    tenantIdOverride?: string,
  ): Promise<StreamableHTTPServerTransport | null> {
    if (!this.sessionIsolation) return null;

    let createdTransport: StreamableHTTPServerTransport | undefined;
    try {
      const loaded = await this.sessionIsolation.loadSession(sessionId, tenantIdOverride ?? null);
      if (!loaded) return null;
      if (roleOverride !== undefined) {
        if (!await this.sessionIsolation.setSessionRole(sessionId, roleOverride)) return null;
      }

      const deletionGuard = this.sessionIsolation.captureSessionRequest(sessionId, true);
      const reattachedTransport = new StreamableHTTPServerTransport({
        ...this.dnsRebindingTransportOptions(),
        sessionIdGenerator: () => sessionId,
        onsessionclosed: async (sid) => { await this.sessionIsolation?.destroySessionDurably(sid, deletionGuard); },
      });
      createdTransport = reattachedTransport;

      reattachedTransport.onclose = () => {
        deletionGuard.release();
        const sid = reattachedTransport.sessionId;
        if (sid && this.detachSessionMappings(sid, reattachedTransport)) {
          if (!this.sessionIsolation?.isSessionClosing(sid)) this.sessionIsolation?.destroySession(sid, deletionGuard);
          console.error(`[EVOKORE-HTTP] Reattached session closed: ${sid}`);
        }
      };

      const sessionServer = this.createMcpServer();
      // The reattachment promise owns this ID until the public handshake
      // completes; concurrent callers must not see an uninitialized transport.
      await sessionServer.connect(reattachedTransport);
      this.fenceTransportMessages(reattachedTransport, sessionId);
      await initializeRecoveredTransport(reattachedTransport, loaded.metadata.get(HTTP_INITIALIZE_METADATA), `127.0.0.1:${this.getAddress().port}`);
      this.transports.set(sessionId, reattachedTransport);
      this.sessionMcpServers.set(sessionId, sessionServer);
      return reattachedTransport;
    } catch (err: any) {
      if (createdTransport) {
        this.detachSessionMappings(sessionId, createdTransport);
        await createdTransport.close().catch(() => {});
      }
      console.error("[EVOKORE-HTTP] Session reattachment failed:", isSessionStoreError(err) ? "Session store failure" : "Transport recovery failure");
      if (isSessionStoreError(err)) throw err;
      return null;
    }
  }

  private async getOrCreateReattachedTransport(
    sessionId: string,
    roleOverride?: string,
    tenantIdOverride?: string,
  ): Promise<StreamableHTTPServerTransport | null> {
    for (;;) {
      const existingTransport = this.transports.get(sessionId);
      if (existingTransport) return existingTransport;

      const inFlight = this.reattachingSessions.get(sessionId);
      if (inFlight) {
        // Wait for the current owner without sharing its result. If it
        // failed (for example, due to a tenant mismatch), retry with this
        // caller's owner credentials rather than returning a false 404.
        await inFlight.catch(() => {});
        continue;
      }

      const created = this.reattachSession(sessionId, roleOverride, tenantIdOverride);
      this.reattachingSessions.set(sessionId, created);
      try {
        return await created;
      } finally {
        if (this.reattachingSessions.get(sessionId) === created) {
          this.reattachingSessions.delete(sessionId);
        }
      }
    }
  }

  private async guardRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      await this.handleRequest(req, res);
    } catch (err) {
      const storeError = isSessionStoreError(err);
      const kind = storeError ? "SessionStoreError" : err instanceof Error && err.name ? err.name : "UnknownError";
      console.error(`[EVOKORE-HTTP] request failed: ${kind}`);
      if (res.headersSent || res.writableEnded) {
        res.destroy();
        return;
      }
      const malformed = err instanceof MalformedRequestUrlError;
      const corrupt = storeError && err.kind === "corrupt";
      const unavailable = storeError && !corrupt;
      const status = malformed ? 400 : unavailable ? 503 : 500;
      const payload = JSON.stringify(storeError ? {
        jsonrpc: "2.0", id: null,
        error: {
          code: corrupt ? -32003 : -32002,
          message: corrupt ? "Stored session is corrupt" : "Session store unavailable",
          data: sessionStoreErrorMetadata(err),
        },
      } : {
        error: malformed ? "Malformed request URL" : "Internal server error",
      });
      res.writeHead(status, {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(payload),
        Connection: "close",
        ...(unavailable ? { "Retry-After": "1" } : {}),
      });
      res.end(payload);
    }
  }

  /**
   * Starts the HTTP server and begins accepting connections.
   * Returns a promise that resolves once the server is listening.
   */
  async start(): Promise<void> {
    this.warnIfExposedWithoutAuth();
    this.httpServer = http.createServer((req, res) => {
      void this.guardRequest(req, res);
    });

    // Approval WebSockets are disabled in every mode. Return one generic
    // response without inspecting Origin, credentials, or legacy settings.
    this.httpServer.on("upgrade", (req, socket) => {
      // HTTP hands upgraded sockets to us; peer resets must close only
      // this connection, not become uncaught errors in the server process.
      socket.on("error", () => socket.destroy());
      let requestPath = "";
      try {
        requestPath = new URL(req.url ?? "/", "http://localhost").pathname;
      } catch {
        socket.destroy();
        return;
      }

      if (requestPath !== "/ws/approvals") {
        socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
        socket.destroy();
        return;
      }

      const body = "Approval WebSocket unavailable\r\n";
      socket.end(
        "HTTP/1.1 403 Forbidden\r\n" +
        "Connection: close\r\n" +
        "Content-Type: text/plain; charset=utf-8\r\n" +
        "Cache-Control: no-store\r\n" +
        `Content-Length: ${Buffer.byteLength(body)}\r\n` +
        "\r\n" +
        body
      );
    });

    return new Promise<void>((resolve, reject) => {
      this.httpServer!.on("error", (err) => {
        console.error("[EVOKORE-HTTP] Server error:", err.message);
        reject(err);
      });

      // S9-11: a loopback bind opens 127.0.0.1 AND ::1 (ipv6Only) so "localhost" is unambiguous; any other host stays one listener.
      listenLoopback(this.httpServer!, { port: this.port, host: this.host }).then((handle) => {
        this.loopback = handle;
        console.error(`[EVOKORE-HTTP] Listening on http://${bracketedHost(this.host)}:${this.getAddress().port} instanceId=${this.instanceId}`);
        if (handle.secondary) console.error(`[EVOKORE-HTTP] Also listening on http://[${LOOPBACK_V6}]:${handle.port}`);

        // Start intervals only after the server is confirmed listening.
        // If port binding fails, reject() fires and no intervals are leaked.

        // Periodically clean expired sessions and their orphaned transports (every 60 seconds)
        if (this.sessionIsolation) {
          this.cleanupInterval = setInterval(() => {
            this.sessionIsolation?.cleanExpired();

            // Close transports whose sessions were just cleaned up.
            // When cleanExpired() removes a SessionState, the transport entry in
            // this.transports becomes orphaned — it holds an open SSE connection
            // and its associated rate limit counters (stored inside SessionState)
            // are already gone. Pruning these prevents unbounded transport and
            // counter accumulation for sessions that expired without an explicit
            // transport close event.
            for (const [sessionId, transport] of this.transports.entries()) {
              if (!this.sessionIsolation?.hasTrackedSession(sessionId) && !this.sessionIsolation?.isSessionDeletionPending(sessionId)) {
                const detached = this.detachSessionMappings(sessionId, transport);
                if (!detached) continue;
                this.auditLog.log("session_expire", "success", { sessionId });
                this.telemetryManager?.recordSessionExpire();
                // Remove from both maps before closing so concurrent
                // handleMcpRequest() calls cannot route to a closing transport.
                transport.close().catch((err) => {
                  console.error(`[EVOKORE-HTTP] Error closing expired transport ${sessionId}:`, err.message);
                });
              }
            }
          }, 60_000);
          // Allow the process to exit even if this interval is pending
          if (this.cleanupInterval.unref) {
            this.cleanupInterval.unref();
          }
        }

        // Periodically persist all active sessions to the backing store (every 30 seconds).
        // This ensures state survives crashes between explicit persist points.
        if (this.sessionIsolation) {
          this.persistInterval = setInterval(() => {
            const sessionIds = this.sessionIsolation?.listSessions() ?? [];
            for (const sid of sessionIds) {
              this.sessionIsolation?.persistSession(sid).catch((err) => {
                console.error(`[EVOKORE-HTTP] Periodic persist failed for session ${sid}:`, err?.message || err);
              });
            }
          }, 30_000);
          if (this.persistInterval.unref) {
            this.persistInterval.unref();
          }
        }

        resolve();
      }, reject);
    });
  }

  /**
   * Gracefully shuts down the HTTP server and all active transports.
   */
  async stop(): Promise<void> {
    // Clear the session cleanup interval
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }

    // Clear the periodic persistence interval
    if (this.persistInterval) {
      clearInterval(this.persistInterval);
      this.persistInterval = null;
    }

    // Detach each session before closing its transport. Close callbacks then
    // observe an absent mapping and cannot destroy persistence twice.
    const closePromises: Promise<void>[] = [];
    const persistenceFailures: string[] = [];
    for (const [sessionId, transport] of this.transports.entries()) {
      try {
        await this.sessionIsolation?.persistSessionForShutdown(sessionId);
      } catch {
        persistenceFailures.push(sessionId);
        console.error(`[EVOKORE-HTTP] Shutdown persistence failed for session ${sessionId}`);
      }
      if (!this.detachSessionMappings(sessionId, transport)) continue;
      closePromises.push(
        transport.close().catch((err) => {
          console.error(`[EVOKORE-HTTP] Error closing transport for session ${sessionId}:`, err.message);
        })
      );
    }
    this.sessionMcpServers.clear();
    await Promise.all(closePromises);

    // Close the HTTP server
    if (this.httpServer) {
      // Closes the ::1 listener (when bound) together with the primary; neither handle outlives stop().
      if (this.loopback) { await this.loopback.close(); this.loopback = null; }
      else await closeServer(this.httpServer);
      console.error("[EVOKORE-HTTP] Server stopped.");
      this.httpServer = null;
    }
    if (persistenceFailures.length) throw new Error(`HTTP shutdown completed with ${persistenceFailures.length} session persistence failure(s)`);
  }

  getAddress(): { host: string; port: number } {
    if (this.httpServer) {
      const addr = this.httpServer.address();
      if (addr && typeof addr === "object") {
        return { host: addr.address, port: addr.port };
      }
    }
    return { host: this.host, port: this.port };
  }

  /** Every live listener's address (127.0.0.1 and, when bound, ::1); empty when stopped. */
  getListenerAddresses(): { host: string; port: number }[] {
    const out: { host: string; port: number }[] = [];
    for (const s of [this.httpServer, this.loopback?.secondary]) {
      const addr = s?.address();
      if (addr && typeof addr === "object") out.push({ host: addr.address, port: addr.port });
    }
    return out;
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = req.url ?? "/";
    if (url === "/mcp") preserveMcpResponseFraming(req, res);
    const isMetricsPath = url === "/metrics" || url === "/metrics/";

    // Health check endpoint -- always public, bypasses auth
    if (url === "/health" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", transport: "streamable-http", instanceId: this.instanceId, requestedPort: this.port, port: this.getAddress().port }));
      return;
    }

    // Opt-in admin shutdown (EVOKORE_ADMIN_SHUTDOWN_TOKEN): a Windows operator with no signal and no IPC channel.
    // Loopback peer + constant-time token compare; with no token configured the route does not exist (404 below).
    if (this.adminShutdown && url === "/admin/shutdown") {
      if (req.method !== "POST") { res.writeHead(405, { "Content-Type": "application/json", Allow: "POST" }); res.end(JSON.stringify({ error: "POST required" })); return; }
      const remote = (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
      const header = req.headers["x-evokore-admin-token"];
      const bearer = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization ?? ""));
      const supplied = Buffer.from(String(Array.isArray(header) ? header[0] : header ?? bearer?.[1] ?? ""));
      const expected = Buffer.from(this.adminShutdown.token);
      const tokenOk = supplied.length === expected.length && timingSafeEqual(supplied, expected);
      if (remote !== "127.0.0.1" && remote !== "::1") { res.writeHead(403, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: "loopback only" })); return; }
      if (!tokenOk) { res.writeHead(401, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: "invalid admin token" })); return; }
      res.writeHead(202, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "shutting-down" }), () => { try { this.adminShutdown?.trigger("admin-endpoint"); } catch { /* shutdown is already idempotent */ } });
      return;
    }

    // Authentication middleware: reject unauthenticated requests before routing
    let authClaims: Record<string, unknown> | undefined;
    if (this.authConfig && this.authConfig.required) {
      if (!isPublicPath(url)) {
        const authResult = await authenticateRequest(req, this.authConfig);
        if (!authResult.authorized) {
          if (!isMetricsPath) {
            this.auditLog.log("auth_failure", "failure", {
              metadata: { path: url, error: authResult.error || "Unauthorized" },
            });
            this.telemetryManager?.recordAuthFailure();
          }
          sendUnauthorizedResponse(
            res,
            authResult.error || "Unauthorized",
            authResult.statusCode === 403 ? 403 : 401
          );
          return;
        }
        if (!isMetricsPath) {
          this.auditLog.log("auth_success", "success", {
            actor: (authResult.claims?.sub as string) ?? "unknown",
            metadata: { path: url },
          });
          this.telemetryManager?.recordAuthSuccess();
        }
        authClaims = authResult.claims;
      }
    }

    if (isMetricsPath && req.method === "GET") {
      if (!this.telemetryManager?.isEnabled()) {
        res.writeHead(503, { "Content-Type": "text/plain; version=0.0.4; charset=utf-8" });
        res.end("# EVOKORE telemetry is disabled. Set EVOKORE_TELEMETRY=true to enable /metrics.\n");
        return;
      }

      res.writeHead(200, { "Content-Type": "text/plain; version=0.0.4; charset=utf-8" });
      res.end(this.telemetryManager.getPrometheusMetrics());
      return;
    }

    // MCP endpoint
    if (url === "/mcp") {
      const roleOverride = (authClaims?.role as string | undefined) ?? undefined;
      // Extract tenantId from the JWT `sub` claim so new sessions can be
      // namespaced under ~/.evokore/tenants/{tenantId}/sessions/ when
      // EVOKORE_TENANT_SCOPING=true. Undefined for non-JWT / static-token
      // deployments keeps the legacy flat layout.
      const tenantIdOverride = (authClaims?.sub as string | undefined) ?? undefined;
      await this.handleMcpRequest(req, res, roleOverride, tenantIdOverride);
      return;
    }

    // Anything else: 404
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found" }));
  }

  private async handleMcpRequest(req: http.IncomingMessage, res: http.ServerResponse, roleOverride?: string, tenantIdOverride?: string): Promise<void> {
    const sessionId = req.headers["mcp-session-id"];
    const request = typeof sessionId === "string" ? this.sessionIsolation?.captureSessionRequest(sessionId, req.method === "DELETE") : undefined;
    try { await this.dispatchMcpRequest(req, res, roleOverride, tenantIdOverride, request); }
    finally { request?.release(); }
  }

  private async dispatchMcpRequest(req: http.IncomingMessage, res: http.ServerResponse, roleOverride?: string, tenantIdOverride?: string, request?: { isCurrent: () => boolean }): Promise<void> {
    // The SDK snapshots req.auth before reading the body and passes it as
    // extra.authInfo. Concurrent requests must not share their authority.
    (req as http.IncomingMessage & { auth?: AuthInfo }).auth = requestAuthInfo(
      roleOverride ?? process.env.EVOKORE_ROLE ?? null,
      tenantIdOverride ?? null,
    );
    // Reject before a transport or session server is created. The same
    // allowlist is also passed into the SDK transport so a request that
    // reaches handleRequest is checked again.
    if (this.rejectDisallowedAuthority(req, res)) return;
    // Reject malformed DELETE versions before durable access checks, legacy
    // migration, role refresh, or recovery can mutate session state.
    if (req.method === "DELETE" && this.rejectUnsupportedProtocol(req, res)) return;

    // Look up existing session from header
    const sessionId = req.headers["mcp-session-id"] as string | undefined;

    if (sessionId && this.transports.has(sessionId)) {
      if (this.sessionIsolation) {
        const access = await this.sessionIsolation.validateSessionAccess(sessionId, tenantIdOverride ?? null, req.method === "DELETE");
        if (access !== "active") {
          // Owner mismatches are rejected without closing the live session.
          // Expired/missing state is stale and may be detached exactly once.
          if ((access === "expired" || access === "missing") && !this.sessionIsolation.isSessionClosing(sessionId)) {
            await this.detachStaleSession(sessionId, access);
          }
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({
            jsonrpc: "2.0",
            error: {
              code: -32001,
              message: "Session not found",
              data: { sessionId },
            },
            id: null,
          }));
          return;
        }
      }

      // sessionIsolation is optional: when unset, the live transport map is
      // the complete session authority and no TTL/tenant predicate applies.
      const transport = this.transports.get(sessionId);
      if (!transport) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
            jsonrpc: "2.0",
            error: {
              code: -32001,
              message: "Session not found",
              data: { sessionId },
            },
            id: null,
          }));
        return;
      }
      // Refresh the session role from the incoming JWT claim so that role
      // changes (promotion/demotion) propagate without requiring a new
      // MCP session. Missing claim leaves the current role untouched.
      if (roleOverride !== undefined && req.method !== "DELETE") {
        if (this.sessionIsolation && !await this.sessionIsolation.setSessionRole(sessionId, roleOverride)) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Session not found" }));
          return;
        }
      }
      if (request && !request.isCurrent()) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Session not found" }));
        return;
      }
      if (req.method === "DELETE") await this.finishDurableDelete(sessionId, request);
      await transport.handleRequest(req, res);
      return;
    }

    if (sessionId && !this.transports.has(sessionId)) {
      if (this.sessionIsolation) {
        const reattachedTransport = await this.getOrCreateReattachedTransport(
          sessionId,
          roleOverride,
          tenantIdOverride,
        );
        if (reattachedTransport && this.transports.get(sessionId) === reattachedTransport) {
          const access = await this.sessionIsolation.validateSessionAccess(sessionId, tenantIdOverride ?? null, req.method === "DELETE");
          if (access !== "active") {
            if ((access === "expired" || access === "missing") && !this.sessionIsolation.isSessionClosing(sessionId)) {
              await this.detachStaleSession(sessionId, access);
            }
            res.writeHead(404, { "Content-Type": "application/json" });
            res.end(JSON.stringify({
            jsonrpc: "2.0",
            error: {
              code: -32001,
              message: "Session not found",
              data: { sessionId },
            },
            id: null,
          }));
            return;
          }
          if (roleOverride !== undefined) {
            if (!await this.sessionIsolation.setSessionRole(sessionId, roleOverride)) {
              res.writeHead(404, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ error: "Session not found" }));
              return;
            }
          }
          console.error(`[EVOKORE-HTTP] Session reattached: ${sessionId}`);

          // Emit webhook event for reattachment
          if (this.webhookManager) {
            this.webhookManager.emit("session_resumed", { sessionId });
          }
          this.auditLog.log("session_resume", "success", { sessionId });
          this.telemetryManager?.recordSessionResume();

          // Handle the request with the reattached transport
          if (request && !request.isCurrent()) {
            res.writeHead(404, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Session not found" }));
            return;
          }
          if (req.method === "DELETE") await this.finishDurableDelete(sessionId, request);
          await reattachedTransport.handleRequest(req, res);
          return;
        }
      }

      // Session not found in persistent store (or no store configured): 404
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        jsonrpc: "2.0",
        error: {
          code: -32001,
          message: "Session not found",
          data: { sessionId },
        },
        id: null,
      }));
      return;
    }

    // No session header: create a new transport for this connection.
    // Only POST requests can initialize a new session.
    if (req.method !== "POST") {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "New sessions must be initialized with a POST request" }));
      return;
    }

    // One MCP Server (Protocol) per session transport — SDK forbids multi-connect.
    const sessionServer = this.createMcpServer();

    let deletionGuard: ReturnType<SessionIsolation["captureSessionRequest"]> | undefined;
    const transport = new StreamableHTTPServerTransport({
      ...this.dnsRebindingTransportOptions(),
      sessionIdGenerator: () => randomUUID(),
      onsessionclosed: async (sid) => { await this.sessionIsolation?.destroySessionDurably(sid, deletionGuard); },
      onsessioninitialized: (newSessionId: string) => {
        this.transports.set(newSessionId, transport);
        this.sessionMcpServers.set(newSessionId, sessionServer);
        const role = roleOverride ?? process.env.EVOKORE_ROLE ?? null;
        this.sessionIsolation?.createSession(newSessionId, role, tenantIdOverride);
        deletionGuard = this.sessionIsolation?.captureSessionRequest(newSessionId, true);
        this.fenceTransportMessages(transport, newSessionId);
        this.auditLog.log("session_create", "success", {
          sessionId: newSessionId,
          actor: role ?? "system",
          metadata: { transport: "http", tenantId: tenantIdOverride },
        });
        this.telemetryManager?.recordSessionStart();
        console.error(`[EVOKORE-HTTP] Session initialized: ${newSessionId}`);
      },
    });

    transport.onclose = () => {
      deletionGuard?.release();
      const sid = transport.sessionId;
      if (sid && this.detachSessionMappings(sid, transport)) {
        if (!this.sessionIsolation?.isSessionClosing(sid)) this.sessionIsolation?.destroySession(sid, deletionGuard);
        console.error(`[EVOKORE-HTTP] Session closed: ${sid}`);
      }
    };

    await sessionServer.connect(transport);
    const receive = transport.onmessage;
    transport.onmessage = (message, extra) => {
      const initialize = InitializeRequestSchema.safeParse(message);
      if (!initialize.success || !this.sessionIsolation || !transport.sessionId) {
        receive?.(message, extra);
        return;
      }
      const sid = transport.sessionId;
      const state = this.sessionIsolation.getSession(sid);
      if (!state) return;
      state.metadata.set(HTTP_INITIALIZE_METADATA, initialize.data.params);
      // The response must not acknowledge recovery support before durable write.
      void this.sessionIsolation.persistSession(sid).then(() => receive?.(message, extra)).catch(async () => {
        await transport.send({jsonrpc:"2.0",id:"id" in message ? message.id : undefined,error:{code:-32603,message:"Session persistence failed"}}).catch(() => {});
        this.detachSessionMappings(sid,transport);
        if (!this.sessionIsolation?.isSessionClosing(sid)) this.sessionIsolation?.destroySession(sid);
        await transport.close().catch(() => {});
      });
    };
    await transport.handleRequest(req, res);
  }

  /**
   * MCP SDK Host/Origin check. Defaults are the loopback authorities of the
   * bound port. EVOKORE_HTTP_ALLOWED_HOSTS and EVOKORE_HTTP_ALLOWED_ORIGINS
   * append exact header values (a reverse proxy's public name, for example).
   */
  private dnsRebindingTransportOptions(): {
    enableDnsRebindingProtection: true;
    allowedHosts: string[];
    allowedOrigins: string[];
  } {
    const port = this.getAddress().port;
    const hosts = new Set<string>([
      `127.0.0.1:${port}`,
      `localhost:${port}`,
      `[::1]:${port}`,
    ]);
    const origins = new Set<string>([
      `http://127.0.0.1:${port}`,
      `http://localhost:${port}`,
      `http://[::1]:${port}`,
    ]);
    if (!isWildcardBind(this.host) && !isLoopbackBind(this.host)) {
      const authority = bracketedHost(this.host);
      hosts.add(`${authority}:${port}`);
      origins.add(`http://${authority}:${port}`);
    }
    for (const extra of csvEnv(process.env.EVOKORE_HTTP_ALLOWED_HOSTS)) hosts.add(extra);
    for (const extra of csvEnv(process.env.EVOKORE_HTTP_ALLOWED_ORIGINS)) origins.add(extra);
    return {
      enableDnsRebindingProtection: true,
      allowedHosts: [...hosts],
      allowedOrigins: [...origins],
    };
  }

  private headerValue(value: string | string[] | undefined): string | undefined {
    if (Array.isArray(value)) return value[0];
    return value;
  }

  /**
   * Returns true when the response has already been finished with 403.
   * A foreign Host, or a present Origin outside the allowlist, must not
   * allocate a session.
   */
  private rejectDisallowedAuthority(req: http.IncomingMessage, res: http.ServerResponse): boolean {
    const options = this.dnsRebindingTransportOptions();
    const hostHeader = this.headerValue(req.headers.host);
    if (!hostHeader || !options.allowedHosts.includes(hostHeader)) {
      this.writeAuthorityRejection(res, `Invalid Host header: ${hostHeader}`);
      return true;
    }
    const originHeader = this.headerValue(req.headers.origin);
    if (originHeader && !options.allowedOrigins.includes(originHeader)) {
      this.writeAuthorityRejection(res, `Invalid Origin header: ${originHeader}`);
      return true;
    }
    return false;
  }

  private writeAuthorityRejection(res: http.ServerResponse, message: string): void {
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      error: { code: -32000, message },
      id: null,
    });
    res.writeHead(403, {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(payload),
      Connection: "close",
    });
    res.end(payload);
  }

  private warnIfExposedWithoutAuth(): void {
    if (this.authConfig?.required === true) return;
    if (isLoopbackBind(this.host)) return;
    console.error(
      `[EVOKORE-HTTP] Warning: binding ${this.host} without authentication. ` +
      "Set EVOKORE_AUTH_REQUIRED=true before exposing the MCP HTTP endpoint."
    );
  }
}
// @AI:NAV[END:class-httpserver]
