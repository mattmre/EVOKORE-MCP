// @AI:NAV[SEC:imports] Import declarations
import fs from "fs/promises";
import fsSync from "fs";
import path from "path";
import { AsyncLocalStorage } from "node:async_hooks";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ContainedStdioTransport, type ContainedStdioParams } from "./ContainedStdioTransport";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { DEFAULT_REQUEST_TIMEOUT_MSEC } from "@modelcontextprotocol/sdk/shared/protocol.js";
import { Tool, CallToolRequestSchema, McpError, ErrorCode, isJSONRPCRequest, isJSONRPCErrorResponse, isJSONRPCResultResponse } from "@modelcontextprotocol/sdk/types.js";
import { SecurityManager, type ToolApprovalHints } from "./SecurityManager";
import type { ProxyToolRoute } from "./ToolCatalogIndex";
import { WebhookManager } from "./WebhookManager";
import { resolveCommandForPlatform } from "./utils/resolveCommandForPlatform";
import { findExecutable, describeMissingCommand } from "./utils/findExecutable";
import { mergeChildEnv } from "./utils/childEnv";
import { isLegitimatelyMissingStateFile } from "./stateFileStatus";
// @AI:NAV[END:imports]

const PROXY_CLIENT_VERSION: string = require("../package.json").version;
const DEFAULT_CONFIG_FILE = path.resolve(__dirname, "../mcp.config.json");
const ENV_PLACEHOLDER_REGEX = /\$\{(\w+)\}/g;
const DEFAULT_CHILD_SERVER_BOOT_TIMEOUT_MS = 15000;
const DEFAULT_PROXY_REQUEST_TIMEOUT_MS = 60000;
const MAX_NODE_TIMEOUT_MS = 2 ** 31 - 1;
const SDK_REQUEST_TIMEOUT_MARGIN_MS = 1000;

/** `killed` is retained for caller compatibility; manager-level PID termination is no longer performed. */
export interface StopAllResult { closed: number; killed: number[]; failures: string[] }

class ProxyRequestTimeoutError extends McpError {
  constructor(toolName: string, serverId: string, timeoutMs: number) {
    super(ErrorCode.RequestTimeout,
      `Proxied tool '${toolName}' on server '${serverId}' timed out after ${timeoutMs}ms`,
      { type: "evokore_proxy_timeout", timeoutMs, cancellationRequested: true });
  }
}

// @AI:NAV[SEC:interface-ratelimitconfig] interface RateLimitConfig
interface RateLimitConfig {
  requestsPerMinute?: number;       // per-server limit
  toolLimits?: Record<string, number>;  // per-tool overrides (requests per minute)
}
// @AI:NAV[END:interface-ratelimitconfig]

// @AI:NAV[SEC:interface-serverconfig] interface ServerConfig
interface ServerConfig {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  transport?: "stdio" | "http";
  url?: string;
  cwd?: string;
  disabled?: boolean;
  rateLimit?: RateLimitConfig;
}
// @AI:NAV[END:interface-serverconfig]

// @AI:NAV[SEC:interface-serverstate] interface ServerState
export interface ServerState {
  id: string;
  status: 'booting' | 'connected' | 'error' | 'disconnected';
  connectionType: 'stdio' | 'sse' | 'http';
  errorCount: number;
  lastPing: number;
  registeredToolCount: number;
  /** Message of the failure that put the server in 'error' (boot or reconnect). */
  lastError?: string;
  /** Where boot is (or stopped, when status is 'error'). */
  bootPhase?: 'resolving' | 'connecting' | 'listing-tools' | 'ready';
}
// @AI:NAV[END:interface-serverstate]

export interface ProxyManagerState {
  clients: Map<string, Client>;
  transports: Map<string, ContainedStdioTransport | StreamableHTTPClientTransport>;
  toolRegistry: Map<string, ProxyToolRoute>;
  proxiedToolAnnotations: Map<string, Tool["annotations"]>;
  cachedTools: Tool[];
  serverRegistry: Map<string, ServerState>;
  rateLimitBuckets: Map<string, TokenBucket>;
}

// @AI:NAV[SEC:class-tokenbucket] class TokenBucket
export class TokenBucket {
  private tokens: number;
  private lastRefill: number;
  private maxTokens: number;
  private refillRatePerMs: number;

  constructor(requestsPerMinute: number) {
    this.maxTokens = requestsPerMinute;
    this.tokens = requestsPerMinute;
    this.lastRefill = Date.now();
    this.refillRatePerMs = requestsPerMinute / 60000;
  }

  tryConsume(): boolean {
    this.refill();
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return true;
    }
    return false;
  }

  getRetryAfterMs(): number {
    this.refill();
    if (this.tokens >= 1) return 0;
    return Math.ceil((1 - this.tokens) / this.refillRatePerMs);
  }

  getCapacity(): number {
    return this.maxTokens;
  }

  getRefillRatePerMs(): number {
    return this.refillRatePerMs;
  }

  private refill(): void {
    const now = Date.now();
    const elapsed = now - this.lastRefill;
    this.tokens = Math.min(this.maxTokens, this.tokens + elapsed * this.refillRatePerMs);
    this.lastRefill = now;
  }
}
// @AI:NAV[END:class-tokenbucket]

interface ProxyDispatchEvidence {
  transport: Transport | undefined;
  requestIds: Set<string | number>;
  receivedProtocolResponse: boolean;
}

// @AI:NAV[SEC:class-proxymanager] class ProxyManager
export class ProxyManager {
  private readonly dispatchEvidence = new AsyncLocalStorage<ProxyDispatchEvidence>();
  private readonly wireEvidence = new WeakMap<Transport, Map<string | number, ProxyDispatchEvidence>>();
  private clients: Map<string, Client> = new Map();
  private transports: Map<string, ContainedStdioTransport | StreamableHTTPClientTransport> = new Map();
  private toolRegistry: Map<string, ProxyToolRoute> = new Map();
  /** Child-advertised annotations, keyed by the prefixed tool name. */
  private proxiedToolAnnotations = new Map<string, Tool["annotations"]>();
  private cachedTools: Tool[] = [];
  private security: SecurityManager;
  private webhookManager: WebhookManager | null;
  private serverRegistry: Map<string, ServerState> = new Map();
  private toolCooldowns: Map<string, number> = new Map();
  private rateLimitBuckets: Map<string, TokenBucket> = new Map();
  private cooldownSweepInterval: ReturnType<typeof setInterval> | null = null;
  /** loadServers() calls still running, and whether the entrypoint announced a boot it has not started yet. */
  private bootsInFlight = 0;
  private bootExpected = false;
  private stopped = false;
  /** Transports created by an in-flight boot (not in `transports` until connected), so stopAll can reach them. */
  private pendingTransports = new Set<ContainedStdioTransport | StreamableHTTPClientTransport>();

  constructor(security: SecurityManager, webhookManager?: WebhookManager) {
    this.security = security;
    this.webhookManager = webhookManager ?? null;
    this.startCooldownSweep();
  }

  captureState(): ProxyManagerState {
    return {
      clients: this.clients,
      transports: this.transports,
      toolRegistry: this.toolRegistry,
      proxiedToolAnnotations: this.proxiedToolAnnotations,
      cachedTools: this.cachedTools,
      serverRegistry: this.serverRegistry,
      rateLimitBuckets: this.rateLimitBuckets,
    };
  }

  restoreState(state: ProxyManagerState): void {
    const currentClients = this.clients;
    const currentTransports = this.transports;

    if (this.cooldownSweepInterval) {
      clearInterval(this.cooldownSweepInterval);
      this.cooldownSweepInterval = null;
    }

    this.clients = state.clients;
    this.transports = state.transports;
    this.toolRegistry = state.toolRegistry;
    this.proxiedToolAnnotations = state.proxiedToolAnnotations;
    this.cachedTools = state.cachedTools;
    this.serverRegistry = state.serverRegistry;
    this.rateLimitBuckets = state.rateLimitBuckets;
    this.startCooldownSweep();

    this.cleanupOldClients(currentClients, currentTransports);
  }

  private startCooldownSweep(): void {
    this.cooldownSweepInterval = setInterval(() => {
      const now = Date.now();
      for (const [key, expiry] of this.toolCooldowns.entries()) {
        if (now >= expiry) this.toolCooldowns.delete(key);
      }
    }, 60_000);
    this.cooldownSweepInterval.unref();
  }

  private getConfigFilePath(): string {
    const overridePath = process.env.EVOKORE_MCP_CONFIG_PATH;
    return overridePath ? path.resolve(overridePath) : DEFAULT_CONFIG_FILE;
  }

  private getChildServerBootTimeoutMs(): number {
    const configuredTimeoutMs = Number(process.env.EVOKORE_CHILD_SERVER_BOOT_TIMEOUT_MS);
    if (Number.isFinite(configuredTimeoutMs) && configuredTimeoutMs > 0) {
      return configuredTimeoutMs;
    }

    return DEFAULT_CHILD_SERVER_BOOT_TIMEOUT_MS;
  }

  private getProxyRequestTimeoutMs(): number {
    const configuredTimeoutMs = Number(process.env.EVOKORE_PROXY_REQUEST_TIMEOUT_MS);
    if (Number.isFinite(configuredTimeoutMs) && configuredTimeoutMs > 0) {
      // Keep the proxy timer and the SDK timer (proxy + margin) within Node's
      // supported setTimeout range. Oversized configuration is capped so the
      // proxy still times out before the SDK's local timeout.
      return Math.min(configuredTimeoutMs, MAX_NODE_TIMEOUT_MS - SDK_REQUEST_TIMEOUT_MARGIN_MS);
    }
    return DEFAULT_PROXY_REQUEST_TIMEOUT_MS;
  }

  private async withTimeout<T>(promise: Promise<T>, timeoutMs: number, timeoutMessage: string,
    onTimeout?: () => void, timeoutError: Error = new Error(timeoutMessage)): Promise<T> {
    let timeoutHandle: NodeJS.Timeout | undefined;

    try {
      return await Promise.race([
        promise,
        new Promise<T>((_, reject) => {
          timeoutHandle = setTimeout(() => {
            reject(timeoutError);
            onTimeout?.();
          }, timeoutMs);
        })
      ]);
    } finally {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
      }
    }
  }

  private normalizeCooldownArgs(value: any): any {
    if (Array.isArray(value)) {
      return value.map((item) => this.normalizeCooldownArgs(item));
    }

    if (value && typeof value === "object") {
      const normalized: Record<string, unknown> = Object.create(null);
      for (const key of Object.keys(value).sort()) {
        normalized[key] = this.normalizeCooldownArgs(value[key]);
      }
      return normalized;
    }

    return value;
  }

  private resolveConfigString(serverId: string, key: string, value?: string): string | undefined {
    if (value === undefined) {
      return value;
    }

    const missingVars = new Set<string>();
    const resolvedValue = value.replace(ENV_PLACEHOLDER_REGEX, (_match, varName: string) => {
      const envValue = process.env[varName];
      if (envValue === undefined) {
        missingVars.add(varName);
        return "";
      }
      return envValue;
    });

    if (missingVars.size > 0) {
      const missingList = Array.from(missingVars).map((varName) => `\${${varName}}`).join(", ");
      throw new Error(`Unresolved env placeholder(s) for child server '${serverId}' key '${key}': ${missingList}`);
    }

    return resolvedValue;
  }

  private resolveConfigArgs(serverId: string, args?: string[]): string[] {
    if (!args) {
      return [];
    }

    return args.map((value, index) => this.resolveConfigString(serverId, `args[${index}]`, value) as string);
  }

  private getCooldownKey(toolName: string, args: any): string {
    const normalizedArgs = this.normalizeCooldownArgs(args ?? {});
    return `${toolName}:${JSON.stringify(normalizedArgs)}`;
  }

  private reconnecting = new Set<string>();

  private recordServerError(serverState?: ServerState) {
    if (!serverState) return;

    serverState.errorCount++;
    if (serverState.errorCount >= 5) {
      serverState.status = 'error';
      // Trigger background reconnect for persistently failing servers
      this.reconnectServer(serverState.id).catch(() => {});
    }
  }

  /**
   * A returned MCP result proves that the child completed the protocol request.
   * Reset transport health independently from the tool result's isError flag.
   */
  private recordServerSuccess(serverState?: ServerState) {
    if (!serverState) return;

    // This synchronous update runs in request-completion order on the event loop.
    serverState.errorCount = 0;
  }

  /** Track public transport envelopes, not SDK error classes or private maps.
   * SDK timeouts and child JSON-RPC errors may have identical McpError codes.
   * Only a matching response received from the child proves a round trip.
   * This includes a valid response followed by SDK output-schema rejection.
   */
  private beginDispatchEvidence(transport: Transport | undefined): ProxyDispatchEvidence {
    if (transport && !this.wireEvidence.has(transport)) {
      const requests = new Map<string | number, ProxyDispatchEvidence>();
      this.wireEvidence.set(transport, requests);
      const send = transport.send.bind(transport);
      transport.send = async (message, options) => {
        const evidence = this.dispatchEvidence.getStore();
        if (evidence?.transport === transport && isJSONRPCRequest(message) && message.method === 'tools/call') {
          requests.set(message.id, evidence);
          evidence.requestIds.add(message.id);
        }
        return send(message, options);
      };
      const onmessage = transport.onmessage;
      transport.onmessage = (message, extra) => {
        if ((isJSONRPCErrorResponse(message) || isJSONRPCResultResponse(message)) && message.id !== undefined) {
          const evidence = requests.get(message.id);
          if (evidence) evidence.receivedProtocolResponse = true;
        }
        onmessage?.(message, extra);
      };
    }
    return { transport, requestIds: new Set(), receivedProtocolResponse: false };
  }

  private endDispatchEvidence(evidence: ProxyDispatchEvidence): void {
    if (!evidence.transport) return;
    const requests = this.wireEvidence.get(evidence.transport);
    for (const id of evidence.requestIds) {
      if (requests?.get(id) === evidence) requests.delete(id);
    }
  }

  private isProtocolResponseError(_error: unknown, _client: Client, evidence: ProxyDispatchEvidence): boolean {
    return evidence?.receivedProtocolResponse === true;
  }

  /**
   * Re-boot a single crashed child server without affecting other servers.
   * Guarded by a reconnecting Set to prevent concurrent reconnect attempts
   * for the same server.
   */
  private async reconnectServer(serverId: string): Promise<void> {
    if (this.stopped || this.reconnecting.has(serverId)) return;
    this.reconnecting.add(serverId);

    try {
      // Close existing client/transport if any
      const oldClient = this.clients.get(serverId);
      if (oldClient) {
        await oldClient.close().catch(() => {});
        if (this.stopped) return;
        this.clients.delete(serverId);
      }
      const oldTransport = this.transports.get(serverId);
      if (oldTransport) {
        await this.closeOwnedTransport(oldTransport);
        if (this.stopped) return;
        this.transports.delete(serverId);
      }

      // Remove stale tool entries for this server
      for (const [prefixedName, entry] of this.toolRegistry) {
        if (entry.serverId === serverId) {
          this.toolRegistry.delete(prefixedName);
        }
      }
      this.cachedTools = this.cachedTools.filter(
        t => !t.name.startsWith(`${serverId}_`)
      );

      // Re-read config to get the server's current definition
      const configFile = this.getConfigFilePath();
      const content = await fs.readFile(configFile, "utf-8");
      if (this.stopped) return;
      const config = JSON.parse(content);
      const serverConfig = config?.servers?.[serverId] as ServerConfig | undefined;
      if (!serverConfig) {
        throw new Error(`Server '${serverId}' not found in config`);
      }

      await this.bootSingleServer(serverId, serverConfig);
      if (this.stopped) return;
      console.error(`[EVOKORE] Server '${serverId}' reconnected successfully`);
    } catch (err: any) {
      console.error(`[EVOKORE] Server '${serverId}' reconnect failed: ${err.message}`);
      const state = this.serverRegistry.get(serverId);
      if (state) state.status = 'error';
    } finally {
      this.reconnecting.delete(serverId);
    }
  }

  private initRateLimitBuckets(serverId: string, rateLimitConfig?: RateLimitConfig): void {
    if (!rateLimitConfig) return;

    if (rateLimitConfig.requestsPerMinute && rateLimitConfig.requestsPerMinute > 0) {
      this.rateLimitBuckets.set(serverId, new TokenBucket(rateLimitConfig.requestsPerMinute));
    }

    if (rateLimitConfig.toolLimits) {
      for (const [toolName, rpm] of Object.entries(rateLimitConfig.toolLimits)) {
        if (rpm > 0) {
          this.rateLimitBuckets.set(`${serverId}/${toolName}`, new TokenBucket(rpm));
        }
      }
    }
  }

  /**
   * Try to consume a token from a session-scoped counter entry.
   * Returns true if the request is allowed, false if rate-limited.
   * Initializes the counter lazily from the global bucket's capacity when first accessed.
   */
  private tryConsumeSessionCounter(
    key: string,
    sessionCounters: Map<string, { tokens: number; lastRefillAt: number }>,
    globalBucket: TokenBucket
  ): boolean {
    let counter = sessionCounters.get(key);
    if (!counter) {
      // Lazy initialization: mirror the global bucket's capacity
      counter = { tokens: globalBucket.getCapacity(), lastRefillAt: Date.now() };
      sessionCounters.set(key, counter);
    }

    // Refill tokens based on elapsed time
    const now = Date.now();
    const elapsed = now - counter.lastRefillAt;
    const capacity = globalBucket.getCapacity();
    const refillRate = globalBucket.getRefillRatePerMs();
    counter.tokens = Math.min(capacity, counter.tokens + elapsed * refillRate);
    counter.lastRefillAt = now;

    if (counter.tokens >= 1) {
      counter.tokens -= 1;
      return true;
    }
    return false;
  }

  /**
   * Compute retry-after duration for a session-scoped counter entry.
   */
  private getSessionCounterRetryAfterMs(
    key: string,
    sessionCounters: Map<string, { tokens: number; lastRefillAt: number }>,
    globalBucket: TokenBucket
  ): number {
    const counter = sessionCounters.get(key);
    if (!counter) return 0;

    // Refill first
    const now = Date.now();
    const elapsed = now - counter.lastRefillAt;
    const capacity = globalBucket.getCapacity();
    const refillRate = globalBucket.getRefillRatePerMs();
    counter.tokens = Math.min(capacity, counter.tokens + elapsed * refillRate);
    counter.lastRefillAt = now;

    if (counter.tokens >= 1) return 0;
    return Math.ceil((1 - counter.tokens) / refillRate);
  }

  private checkRateLimit(
    serverId: string,
    originalToolName: string,
    sessionCounters?: Map<string, { tokens: number; lastRefillAt: number }>
  ): void {
    // Check tool-level bucket first (more specific)
    const toolBucketKey = `${serverId}/${originalToolName}`;
    const toolBucket = this.rateLimitBuckets.get(toolBucketKey);
    if (toolBucket) {
      if (sessionCounters) {
        if (!this.tryConsumeSessionCounter(toolBucketKey, sessionCounters, toolBucket)) {
          const retryMs = this.getSessionCounterRetryAfterMs(toolBucketKey, sessionCounters, toolBucket);
          throw new McpError(
            ErrorCode.InvalidRequest,
            `Rate limit exceeded for ${serverId}/${originalToolName}. Retry after ${Math.ceil(retryMs / 1000)}s.`
          );
        }
      } else if (!toolBucket.tryConsume()) {
        const retryMs = toolBucket.getRetryAfterMs();
        throw new McpError(
          ErrorCode.InvalidRequest,
          `Rate limit exceeded for ${serverId}/${originalToolName}. Retry after ${Math.ceil(retryMs / 1000)}s.`
        );
      }
    }

    // Check server-level bucket
    const serverBucket = this.rateLimitBuckets.get(serverId);
    if (serverBucket) {
      if (sessionCounters) {
        if (!this.tryConsumeSessionCounter(serverId, sessionCounters, serverBucket)) {
          const retryMs = this.getSessionCounterRetryAfterMs(serverId, sessionCounters, serverBucket);
          throw new McpError(
            ErrorCode.InvalidRequest,
            `Rate limit exceeded for server '${serverId}'. Retry after ${Math.ceil(retryMs / 1000)}s.`
          );
        }
      } else if (!serverBucket.tryConsume()) {
        const retryMs = serverBucket.getRetryAfterMs();
        throw new McpError(
          ErrorCode.InvalidRequest,
          `Rate limit exceeded for server '${serverId}'. Retry after ${Math.ceil(retryMs / 1000)}s.`
        );
      }
    }
  }

  private resolveServerEnv(serverId: string, serverEnv?: Record<string, string>): Record<string, string> {
    const resolvedEnv: Record<string, string> = {};
    if (!serverEnv) return resolvedEnv;

    for (const [key, value] of Object.entries(serverEnv)) {
      resolvedEnv[key] = this.resolveConfigString(serverId, key, value) as string;
    }

    return resolvedEnv;
  }

  /** Seam: the one place a stdio child's contained transport is constructed (tests capture the launch parameters here). */
  private createStdioTransport(params: ContainedStdioParams): ContainedStdioTransport {
    return new ContainedStdioTransport(params);
  }

  private async closeOwnedTransport(transport: ContainedStdioTransport | StreamableHTTPClientTransport): Promise<void> {
    this.pendingTransports.add(transport);
    if (transport instanceof ContainedStdioTransport) await transport.closeOwned();
    else await transport.close();
    // A rejected or hung close keeps its ownership reachable for the next stop.
    this.pendingTransports.delete(transport);
  }

  private async bootSingleServer(serverId: string, serverConfig: ServerConfig): Promise<void> {
    // Initial loads and automatic reconnects share this boundary. Shutdown is
    // terminal: a suspended reconnect must never create a new transport later.
    if (this.stopped) return;
    let client: Client | undefined;
    let transport: ContainedStdioTransport | StreamableHTTPClientTransport | undefined;

    // loadServers() pre-registers every enabled server before its first await; a reconnect reuses and resets the
    // entry. Either way the entry exists BEFORE anything below can throw, so a bad ${VAR} or url is a visible 'error'.
    const isHttpTransport = serverConfig.transport === "http";
    const connectionType = isHttpTransport ? "http" : "stdio";
    let serverState = this.serverRegistry.get(serverId);
    if (!serverState) {
      serverState = { id: serverId, status: 'booting', connectionType, errorCount: 0, lastPing: Date.now(), registeredToolCount: 0 };
      this.serverRegistry.set(serverId, serverState);
    } else {
      serverState.status = 'booting';
      serverState.connectionType = connectionType;
      serverState.errorCount = 0;
      serverState.lastPing = Date.now();
      serverState.registeredToolCount = 0;
      delete serverState.lastError;
    }
    serverState.bootPhase = 'resolving';

    try {
      const resolvedUrl = this.resolveConfigString(serverId, "url", serverConfig.url);
      const resolvedCommand = this.resolveConfigString(serverId, "command", serverConfig.command);
      const resolvedArgs = this.resolveConfigArgs(serverId, serverConfig.args);
      const resolvedCwd = this.resolveConfigString(serverId, "cwd", serverConfig.cwd);
      if (isHttpTransport && !resolvedUrl) {
        throw new Error(`HTTP server '${serverId}' requires a 'url' field`);
      }
      const childServerBootTimeoutMs = this.getChildServerBootTimeoutMs();

      console.error(`[EVOKORE] Booting child server: ${serverId} (${connectionType})`);

      this.initRateLimitBuckets(serverId, serverConfig.rateLimit);

      client = new Client(
        { name: `evokore-proxy-${serverId}`, version: PROXY_CLIENT_VERSION },
        { capabilities: {} }
      );

      if (isHttpTransport) {
        transport = new StreamableHTTPClientTransport(new URL(resolvedUrl!));
      } else {
        if (!resolvedCommand) {
          throw new Error(`Stdio server '${serverId}' requires a 'command' field`);
        }

        const cmd = resolveCommandForPlatform(resolvedCommand);

        // Resolve ${VAR} references in env values from process.env
        const resolvedEnv = this.resolveServerEnv(serverId, serverConfig.env);
        // One key per case-insensitive name on Windows (Path vs PATH), configured values winning.
        const env = mergeChildEnv(process.env, resolvedEnv);

        // Verify the command resolves on the child's own PATH before spawning, so a missing
        // interpreter is a clear boot error instead of a raw spawn ENOENT.
        const resolvedExecutable = findExecutable(cmd, env, { cwd: resolvedCwd });
        if (!resolvedExecutable) {
          throw new Error(`Command not found: ${cmd} (searched PATH of child env). ${describeMissingCommand(cmd, env, { cwd: resolvedCwd })}`);
        }

        // The server and its descendants live in a Job Object (win32) / process group (POSIX) owned by this transport.
        // The validated ABSOLUTE path is what launches (a .cmd/.bat shim included): the supervisor runs it through
        // cross-spawn, which on win32 searches the current directory before PATH, so the bare name could start a
        // same-named binary planted in the server's cwd instead of the one that was just checked.
        transport = this.createStdioTransport({ command: resolvedExecutable, args: resolvedArgs, env, cwd: resolvedCwd });
      }

      serverState.bootPhase = 'connecting';
      this.pendingTransports.add(transport);
      await this.withTimeout(
        client.connect(transport),
        childServerBootTimeoutMs,
        `Timed out connecting to child server '${serverId}' after ${childServerBootTimeoutMs}ms`
      );
      if (this.stopped) throw new Error("Proxy shutdown began during connection");
      this.pendingTransports.delete(transport);

      this.clients.set(serverId, client);
      this.transports.set(serverId, transport);

      serverState.status = 'connected';
      serverState.lastPing = Date.now();
      serverState.bootPhase = 'listing-tools';

      // Fetch tools from child and register them
      const { tools } = await this.withTimeout(
        client.listTools(),
        childServerBootTimeoutMs,
        `Timed out listing tools from child server '${serverId}' after ${childServerBootTimeoutMs}ms`
      );
      if (this.stopped) throw new Error("Proxy shutdown began during tool listing");
      // Match Client.cacheToolMetadata()'s Set behavior for duplicate tool
      // names: a name is task-required if any advertised definition marks it
      // required. Optional is retained when any duplicate marks it optional;
      // otherwise keep forbidden if present. This metadata is also the exact
      // route-level signal used to recognize Client.callTool()'s local guard.
      type TaskSupport = NonNullable<Tool["execution"]>["taskSupport"];
      const taskSupportByToolName = new Map<string, Set<TaskSupport>>();
      for (const tool of tools) {
        const taskSupport = tool.execution?.taskSupport;
        if (!taskSupport) continue;
        const supports = taskSupportByToolName.get(tool.name) ?? new Set<TaskSupport>();
        supports.add(taskSupport);
        taskSupportByToolName.set(tool.name, supports);
      }
      const effectiveTaskSupport = (toolName: string): TaskSupport => {
        const supports = taskSupportByToolName.get(toolName);
        if (supports?.has("required")) return "required";
        if (supports?.has("optional")) return "optional";
        if (supports?.has("forbidden")) return "forbidden";
        return undefined;
      };

      let registeredCount = 0;
      let skippedDuplicates = 0;
      for (const tool of tools) {
        const prefixedName = `${serverId}_${tool.name}`;
        const taskSupport = effectiveTaskSupport(tool.name);
        if (this.toolRegistry.has(prefixedName)) {
          const existingRoute = this.toolRegistry.get(prefixedName)!;
          if (existingRoute.serverId === serverId && existingRoute.originalName === tool.name) {
            existingRoute.taskSupport = taskSupport;
            const cachedTool = this.cachedTools.find((candidate) => candidate.name === prefixedName);
            if (cachedTool && taskSupport) {
              cachedTool.execution = { ...cachedTool.execution, taskSupport };
            }
          }
          console.error(`[EVOKORE] Skipping duplicate proxied tool '${prefixedName}' from server '${serverId}' (already registered).`);
          skippedDuplicates++;
          continue;
        }

        this.toolRegistry.set(prefixedName, { serverId, originalName: tool.name, taskSupport });
        this.proxiedToolAnnotations.set(prefixedName, tool.annotations);

        // Clone tool to modify input schema safely
        const modifiedTool = JSON.parse(JSON.stringify(tool));
        modifiedTool.name = prefixedName;

        if (!modifiedTool.inputSchema || typeof modifiedTool.inputSchema !== "object") {
          modifiedTool.inputSchema = { type: "object" };
        }
        if (!modifiedTool.inputSchema.type) {
          modifiedTool.inputSchema.type = "object";
        }
        if (!modifiedTool.inputSchema.properties || typeof modifiedTool.inputSchema.properties !== "object") {
          modifiedTool.inputSchema.properties = {};
        }
        if (taskSupport) {
          modifiedTool.execution = { ...modifiedTool.execution, taskSupport };
        }
        modifiedTool.inputSchema.properties._evokore_approval_token = {
          type: "string",
          description: "If this tool requires approval, the server will return an error with a token. Ask the user for permission, and if granted, retry the tool call with this token."
        };

        this.cachedTools.push(modifiedTool);
        registeredCount++;
      }

      serverState.registeredToolCount = registeredCount;
      serverState.bootPhase = 'ready';

      const duplicateSuffix = skippedDuplicates > 0 ? ` (${skippedDuplicates} duplicate(s) skipped)` : "";
      console.error(`[EVOKORE] Proxied ${registeredCount} tools from '${serverId}'${duplicateSuffix}`);
      if (skippedDuplicates > 0) {
        console.error(
          `[EVOKORE] Duplicate collision summary: ${JSON.stringify({
            serverId,
            skippedDuplicates,
            policy: "first_registration_wins"
          })}`
        );
      }
    } catch (e: any) {
// @AI:NAV[END:class-proxymanager]
      console.error(`[EVOKORE] Failed to boot child server '${serverId}': ${e.message}`);
      let cleanupFailure: string | undefined;
      if (transport) {
        try {
          await this.closeOwnedTransport(transport);
        } catch (error: any) {
          cleanupFailure = String(error?.message ?? error);
        }
      }
      if (client) {
        try {
          await client.close();
        } catch {
          // Best-effort cleanup for timed-out or failed child clients.
        }
      }
      // bootPhase stays at the phase that failed.
      serverState.status = this.stopped ? 'disconnected' : 'error';
      serverState.errorCount++;
      serverState.lastError = String(e?.message ?? e) + (cleanupFailure ? `; cleanup failed: ${cleanupFailure}` : "");
    }
  }

  /** The entrypoint is about to boot the children: until loadServers settles, an unknown server id is "not yet registered", not an error. */
  expectBoot(): void {
    this.bootExpected = true;
  }

  /** True while a boot is announced or running; the registry may still be missing servers. */
  isBootPending(): boolean {
    return this.bootsInFlight > 0 || this.bootExpected;
  }

  async loadServers(options: { deferCleanup?: boolean } = {}): Promise<ProxyManagerState | undefined> {
    this.bootsInFlight++;
    try {
      return await this.loadServersInner(options);
    } finally {
      this.bootsInFlight--;
      this.bootExpected = false;
    }
  }

  private async loadServersInner(options: { deferCleanup?: boolean }): Promise<ProxyManagerState | undefined> {
    const deferCleanup = options.deferCleanup === true;

    // Read and parse the config SYNCHRONOUSLY, before the maps are swapped and before the first await: every enabled
    // server is then registered as 'booting' in the same tick the call was made, so a status request can never
    // observe an empty registry while boot is under way.
    let serverEntries: Array<[string, ServerConfig]> = [];
    try {
      const configFile = this.getConfigFilePath();
      let content: string | undefined;
      try {
        content = fsSync.readFileSync(configFile, "utf-8");
      } catch (e: any) {
        // A raw ENOENT/ENOTDIR can also mean an unreadable path (a file in place of a directory), which is a failure.
        if (e?.code === 'ENOENT' && isLegitimatelyMissingStateFile(configFile)) {
          console.error("[EVOKORE] No mcp.config.json found. Running EVOKORE without proxy execution tools.");
          content = undefined;
        } else throw e;
      }
      if (content !== undefined) {
        const config = JSON.parse(content);
        if (config.servers) {
          serverEntries = Object.entries(config.servers as Record<string, ServerConfig>)
            .filter(([, serverConfig]) => !serverConfig.disabled);
        }
      }
    } catch (e: any) {
      console.error(`[EVOKORE] Failed to load mcp.config.json: ${e.message}`);
    }

    // Reset cooldown sweep before reload
    if (this.cooldownSweepInterval) {
      clearInterval(this.cooldownSweepInterval);
      this.cooldownSweepInterval = null;
    }

    // Build into fresh containers. When catalog publication is deferred, the
    // previous generation remains available for rollback until commitState().
    const previousState: ProxyManagerState = {
      clients: this.clients,
      transports: this.transports,
      toolRegistry: this.toolRegistry,
      proxiedToolAnnotations: this.proxiedToolAnnotations,
      cachedTools: this.cachedTools,
      serverRegistry: this.serverRegistry,
      rateLimitBuckets: this.rateLimitBuckets,
    };

    this.clients = new Map();
    this.transports = new Map();
    this.toolRegistry = new Map();
    this.proxiedToolAnnotations = new Map();
    this.cachedTools = [];
    this.serverRegistry = new Map();
    this.rateLimitBuckets = new Map();

    // Register every enabled server as 'booting' BEFORE the first await (bootSingleServer reuses the entry).
    for (const [serverId, serverConfig] of serverEntries) {
      this.serverRegistry.set(serverId, {
        id: serverId,
        status: 'booting',
        connectionType: serverConfig.transport === "http" ? "http" : "stdio",
        errorCount: 0,
        lastPing: Date.now(),
        registeredToolCount: 0,
        bootPhase: 'resolving',
      });
    }

    if (!this.stopped) {
      const bootResults = await Promise.allSettled(
        serverEntries.map(([serverId, serverConfig]) =>
          this.bootSingleServer(serverId, serverConfig)
        )
      );
      const unexpectedRejections = bootResults.filter(r => r.status === 'rejected');
      if (unexpectedRejections.length > 0) {
        console.error(`[EVOKORE] ${unexpectedRejections.length} server boot(s) threw unexpectedly (should not happen)`);
      }
    }
    // Shutdown began while this boot was running: whatever connected since must not outlive it.
    if (this.stopped) await this.stopAll();

    if (!deferCleanup) {
      this.cleanupOldClients(previousState.clients, previousState.transports);
    }

    this.startCooldownSweep();
    return deferCleanup ? previousState : undefined;
  }

  commitState(previousState: ProxyManagerState): void {
    this.cleanupOldClients(previousState.clients, previousState.transports);
  }

  /**
   * Close every owned client/transport, bounded by `graceMs`. ContainedStdioTransport retains the Job Object/process
   * group ownership used for termination. A cached numeric PID cannot establish ownership after an awaited close:
   * the original process may have exited and its number may now identify an unrelated process. Report a hung/failed
   * close rather than attempting an unowned PID fallback. A boot still running closes whatever it connects later.
   * Legacy killTree/isAlive test options remain accepted for caller compatibility but are deliberately never invoked.
   */
  async stopAll(options: { graceMs?: number; killTree?: (pid: number) => Promise<void>; isAlive?: (pid: number) => boolean } = {}): Promise<StopAllResult> {
    this.stopped = true;
    if (this.cooldownSweepInterval) {
      clearInterval(this.cooldownSweepInterval);
      this.cooldownSweepInterval = null;
    }
    const graceMs = options.graceMs ?? 4500;
    const clients = Array.from(this.clients.entries());
    const owned = new Map<string, ContainedStdioTransport | StreamableHTTPClientTransport>(this.transports);
    const seen = new Set(owned.values());
    let pending = 0;
    for (const transport of this.pendingTransports) if (!seen.has(transport)) {
      owned.set(`(booting)#${pending++}`, transport); seen.add(transport);
    }
    this.clients = new Map();
    this.transports = new Map();
    this.pendingTransports.clear();
    this.toolRegistry = new Map();
    this.proxiedToolAnnotations = new Map();
    this.cachedTools = [];
    for (const state of this.serverRegistry.values()) {
      if (state.status === 'connected' || state.status === 'booting') state.status = 'disconnected';
    }

    const failures: string[] = [];
    const bounded = (label: string, work: Promise<unknown>): Promise<void> => new Promise<void>((resolve) => {
      const timer = setTimeout(() => { failures.push(`${label}: close still running after ${graceMs}ms`); resolve(); }, graceMs);
      work.then(() => { clearTimeout(timer); resolve(); }, (error) => { clearTimeout(timer); failures.push(`${label}: ${error?.message ?? error}`); resolve(); });
    });
    await Promise.all([
      ...clients.map(([id, client]) => bounded(`client ${id}`, client.close())),
      ...Array.from(owned, ([id, transport]) => bounded(`transport ${id}`, this.closeOwnedTransport(transport))),
    ]);

    if (failures.length > 0) console.error(`[EVOKORE] ProxyManager.stopAll: ${failures.join("; ")}`);
    return { closed: clients.length + owned.size, killed: [], failures };
  }

  /**
   * Best-effort cleanup of old client and transport references after a reload swap.
   */
  private cleanupOldClients(
    oldClients: Map<string, Client>,
    oldTransports: Map<string, ContainedStdioTransport | StreamableHTTPClientTransport>
  ): void {
    for (const [id, client] of oldClients) {
      // Skip clients that were re-registered in the new set (same object reference)
      if (this.clients.get(id) === client) continue;
      client.close().catch(() => {});
    }
    for (const [id, transport] of oldTransports) {
      if (this.transports.get(id) === transport) continue;
      this.closeOwnedTransport(transport).catch((error) => console.error(`[EVOKORE] Retired proxy transport cleanup failed: ${error?.message ?? error}`));
    }
  }

  getProxiedTools(): Tool[] {
    return this.cachedTools;
  }

  /**
   * Snapshot of proxy route ownership and execution metadata. Catalog
   * publication must consume these records instead of inferring routes by
   * splitting the prefixed name, since server IDs may contain underscores.
   */
  getProxyRoutes(): Map<string, ProxyToolRoute> {
    return new Map(this.toolRegistry);
  }

  getServerStatusSnapshot(serverId?: string): ServerState[] {
    return Array.from(this.serverRegistry.values())
      .filter((state) => !serverId || state.id === serverId)
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((state) => ({ ...state }));
  }

  async getSanitizedConfig(): Promise<Record<string, any>> {
    try {
      const configFile = this.getConfigFilePath();
      const content = await fs.readFile(configFile, "utf-8");
      const config = JSON.parse(content);

      if (!config.servers) return { servers: {} };

      const sanitized: Record<string, any> = { servers: {} };
      for (const [serverId, serverConfig] of Object.entries(config.servers as Record<string, ServerConfig>)) {
        const sanitizedServer: Record<string, any> = {};
        if (serverConfig.command) sanitizedServer.command = serverConfig.command;
        if (serverConfig.args) sanitizedServer.args = serverConfig.args;
        if (serverConfig.transport) sanitizedServer.transport = serverConfig.transport;
        if (serverConfig.url) sanitizedServer.url = serverConfig.url;
        if (serverConfig.cwd) sanitizedServer.cwd = serverConfig.cwd;
        if (serverConfig.disabled !== undefined) sanitizedServer.disabled = serverConfig.disabled;
        if (serverConfig.env) {
          const redactedEnv: Record<string, string> = {};
          for (const key of Object.keys(serverConfig.env)) {
            redactedEnv[key] = "[REDACTED]";
          }
          sanitizedServer.env = redactedEnv;
        }
        sanitized.servers[serverId] = sanitizedServer;
      }

      return sanitized;
    } catch {
      return { servers: {}, error: "Could not read config file" };
    }
  }

  canHandle(toolName: string): boolean {
    return this.toolRegistry.has(toolName);
  }

  async callProxiedTool(
    toolName: string,
    args: any,
    role?: string | null,
    sessionCounters?: Map<string, { tokens: number; lastRefillAt: number }>,
    expectedRoute?: { serverId?: string; originalName?: string },
    upstreamSignal?: AbortSignal,
    approvalScope?: string,
  ): Promise<any> {
    upstreamSignal?.throwIfAborted();
    const registryEntry = this.toolRegistry.get(toolName);
    if (!registryEntry) {
      throw new McpError(ErrorCode.MethodNotFound, `Tool not found in proxy registry: ${toolName}`);
    }

    if (
      expectedRoute &&
      (registryEntry.serverId !== expectedRoute.serverId ||
        registryEntry.originalName !== expectedRoute.originalName)
    ) {
      throw new McpError(
        ErrorCode.MethodNotFound,
        `Tool '${toolName}' is no longer owned by the published proxy route`,
      );
    }

    const { serverId, originalName } = registryEntry;

    const toolArgs = { ...(args || {}) };

    // Extract and remove the EVOKORE approval token so the child server doesn't complain about unknown args
    const providedToken = toolArgs._evokore_approval_token;
    delete toolArgs._evokore_approval_token;

    // 1. Security Interceptor Check
    const annotations = this.proxiedToolAnnotations.get(toolName);
    const hints: ToolApprovalHints = {
      destructiveHint: annotations?.destructiveHint === true,
      openWorldHint: annotations?.openWorldHint === true,
      readOnlyHint: annotations?.readOnlyHint === true,
    };
    const permission = this.security.checkPermission(toolName, role, hints);

    if (permission === "deny") {
      throw new McpError(ErrorCode.InvalidRequest, `Execution of '${toolName}' is strictly denied by EVOKORE-MCP security policies.`);
    }

    let approvalTokenToConsume: string | undefined;
    if (permission === "require_approval") {
      if (!providedToken || !this.security.validateToken(toolName, providedToken, toolArgs, approvalScope)) {
        const newToken = this.security.generateToken(toolName, toolArgs, approvalScope);
        this.webhookManager?.emit("approval_requested", {
          tool: toolName,
          server: serverId,
          tokenPrefix: newToken.substring(0, 8) + "..."
        });
        return {
          _meta: { evokoreApprovalRequired: true, evokoreApprovalToken: newToken, evokoreApprovalTool: toolName },
          content: [{
            type: "text",
            text: `[EVOKORE-MCP SECURITY INTERCEPTOR] ACTION REQUIRES HUMAN APPROVAL.\n\nYou attempted to call '${toolName}'. You must stop right now and ask the user for explicit permission to execute this tool with these arguments. DO NOT proceed until they say YES.\n\nIf they approve, retry this exact same tool call but add the argument '_evokore_approval_token' with the value '${newToken}'.`
          }],
          isError: true
        };
      }
      // Only consume a valid token once the call is about to be dispatched upstream.
      approvalTokenToConsume = providedToken;
    }

    // 2. Rate Limit Check (proactive, before the call)
    this.checkRateLimit(serverId, originalName, sessionCounters);

    // 3. Cooldown Check (reactive, after previous errors)
    const cooldownKey = this.getCooldownKey(toolName, toolArgs);
    const cooldownExpires = this.toolCooldowns.get(cooldownKey);
    if (cooldownExpires && Date.now() < cooldownExpires) {
      const remainingSeconds = Math.ceil((cooldownExpires - Date.now()) / 1000);
      return {
        content: [{
          type: "text",
          text: `[EVOKORE COOLDOWN] Tool '${toolName}' is currently on cooldown to prevent infinite loops. Please wait ${remainingSeconds} seconds or try a different approach.`
        }],
        isError: true
      };
    }

    let client = this.clients.get(serverId);

    // If the server is in error state, kick off a background reconnect and
    // return an immediate retryable error — never block the MCP caller for
    // up to 15s waiting for child server reboot.
    const serverState = this.serverRegistry.get(serverId);
    if (serverState?.status === 'error') {
      if (!this.reconnecting.has(serverId)) {
        // Fire-and-forget: reconnectServer() guards against concurrent attempts
        // via this.reconnecting and logs its own errors.
        this.reconnectServer(serverId).catch(() => {});
      }
      throw new McpError(
        ErrorCode.InternalError,
        `Child server '${serverId}' is reconnecting. Please retry in a moment.`
      );
    }

    if (!client) {
      throw new McpError(ErrorCode.InternalError, `Client for server '${serverId}' is not connected.`);
    }

    if (serverState) {
      serverState.lastPing = Date.now();
    }

    upstreamSignal?.throwIfAborted();
    if (approvalTokenToConsume) {
      if (!this.security.consumeToken(approvalTokenToConsume)) {
        throw new McpError(
          ErrorCode.InvalidRequest,
          "Approval token is no longer pending or available for this dispatch."
        );
      }
      this.webhookManager?.emit("approval_granted", {
        tool: toolName,
        server: serverId
      });
    }

    const requestTimeoutMs = this.getProxyRequestTimeoutMs();
    const requestController = new AbortController();
    const timeoutError = new ProxyRequestTimeoutError(toolName, serverId, requestTimeoutMs);
    const forwardCancellation = () => requestController.abort(upstreamSignal?.reason);
    upstreamSignal?.addEventListener("abort", forwardCancellation, { once: true });
    if (upstreamSignal?.aborted) forwardCancellation();
    let result: any;
    const evidence = this.beginDispatchEvidence(client.transport);
    try {
      const upstreamCall = this.dispatchEvidence.run(evidence, () => client.callTool({ name: originalName, arguments: toolArgs }, undefined, {
        timeout: Math.max(DEFAULT_REQUEST_TIMEOUT_MSEC, requestTimeoutMs + SDK_REQUEST_TIMEOUT_MARGIN_MS),
        signal: requestController.signal,
      }));
      result = await this.withTimeout(
        upstreamCall,
        requestTimeoutMs,
        timeoutError.message,
        () => requestController.abort(timeoutError),
        timeoutError,
      );
      requestController.signal.throwIfAborted();
    } catch (e: any) {
      if (upstreamSignal?.aborted && !(e instanceof ProxyRequestTimeoutError)) {
        // Caller cancellation provides no evidence about child health.
      } else if (registryEntry.taskSupport === "required") {
        // SDK 1.27.1 Client.callTool() rejects task-required tools before it
        // reaches Protocol.request(). Keep the existing transport streak:
        // this local rejection proves neither transport failure nor recovery.
      } else if (this.isProtocolResponseError(e, client, evidence)) {
        // A JSON-RPC error or post-response SDK validation rejection still
        // proves a round trip. Preserve rejection/cooldown, not a health penalty.
        this.recordServerSuccess(serverState);
      } else {
        this.recordServerError(serverState);
      }
      this.toolCooldowns.set(cooldownKey, Date.now() + 10000); // 10 seconds cooldown on throw
      throw e;
    } finally {
      upstreamSignal?.removeEventListener("abort", forwardCancellation);
      this.endDispatchEvidence(evidence);
    }

    // A protocol response, including isError:true, means the child completed
    // the request. Keep process/transport health separate from tool outcome.
    this.recordServerSuccess(serverState);

    // Analyze Result for Cooldown
    let shouldCooldown = false;
    if (result.isError) {
      shouldCooldown = true;
    } else if (!result.content || result.content.length === 0) {
      shouldCooldown = true;
    } else if (result.content[0].type === "text" && result.content[0].text.length < 15) {
      shouldCooldown = true;
    }

    if (shouldCooldown) {
      this.toolCooldowns.set(cooldownKey, Date.now() + 10000); // 10 seconds
    }

    // Only the local security gate may issue these fields. Child metadata is
    // untrusted even after an approved dispatch; preserve everything else.
    const upstreamMeta = result._meta;
    if (upstreamMeta && (
      "evokoreApprovalRequired" in upstreamMeta
      || "evokoreApprovalToken" in upstreamMeta
      || "evokoreApprovalTool" in upstreamMeta
    )) {
      const metadata = { ...upstreamMeta };
      delete metadata.evokoreApprovalRequired;
      delete metadata.evokoreApprovalToken;
      delete metadata.evokoreApprovalTool;
      return { ...result, _meta: metadata };
    }

    return result;
  }
}
