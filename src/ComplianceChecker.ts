import fs from "fs";
import path from "path";
import crypto from "crypto";

const DEFAULT_STEERING_MODES_PATH = path.resolve(__dirname, "../scripts/steering-modes.json");
const DEFAULT_RULES_PATH = path.resolve(__dirname, "../RULES.md");

// Literal-file policy only; free-form arguments retain conservative substring checks.
const LITERAL_PATH_DELIMITER = /[/\\\s"'`=;|&<>()\[\]{},:]/.source;
const PATH_DELIMITER = `(?:${LITERAL_PATH_DELIMITER}|[?*])`;
const PATH_COMPONENT = /[^/\\\s"'`=;|&<>()\[\]{},:*?]/.source;
const PATH_SEPARATOR = /[/\\]/.source;

function sensitivePathPattern(pattern: string): RegExp | undefined {
  const normalized = pattern.replace(/\\/g, "/");
  if (!normalized || normalized === ".env.example") return undefined;
  let expression: string;
  if (normalized === ".env" || normalized === ".env.*") {
    // Exempt only an exact terminal basename, never delimiters or final newlines.
    expression = `(?!\\.env\\.example(?![\\s\\S]))(?:${PATH_COMPONENT}*\\.env|\\.envrc)(?:[._~-]${PATH_COMPONENT}*)?`;
  } else if (normalized === "*.pem" || normalized === "*.key") {
    expression = `${PATH_COMPONENT}*\\.${normalized.slice(2)}(?:[._~-]${PATH_COMPONENT}*)?`;
  } else if (normalized === "id_rsa" || normalized === "id_ed25519") {
    expression = `(?:${PATH_COMPONENT}*[-_.])?${normalized}(?:[._~-]${PATH_COMPONENT}*)?`;
  } else if (normalized === "credentials") {
    expression = `(?:${PATH_COMPONENT}*[-_.])?credentials(?:[._~]${PATH_COMPONENT}*|-(?:old|bak|backup)(?:[._~-]${PATH_COMPONENT}*)?)?`;
  } else if (normalized === "~/.ssh/id_*") {
    expression = `\\.ssh${PATH_SEPARATOR}id_${PATH_COMPONENT}*`;
  } else {
    // Preserve configured literal substring rules, including trailing separators.
    // Do not reinterpret lost-scope wildcard prose as a global glob policy.
    expression = normalized.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\//g, PATH_SEPARATOR);
    return new RegExp(expression);
  }
  return new RegExp(`(?:^|${PATH_DELIMITER})${expression}(?=$|${PATH_DELIMITER})`);
}

export interface ComplianceResult {
  allowed: boolean;
  reason?: string;
  steeringMode: string;
}

export interface PolicyBundle {
  rulesSections: string[];
  fingerprint: string;
  zeroAccessPaths: string[];
  denyToolNames: string[];
  denyCommandPatterns: string[];
  requireApprovalTools: string[];
}

export interface SteeringMode {
  name: string;
  tools: string[];
  allow_writes: boolean;
  damage_control_level: string;
  focus: string;
}

export class ComplianceChecker {
  private steeringModes: Record<string, SteeringMode>;
  readonly policyBundle: PolicyBundle;
  private readonly steeringModesPath: string;
  private readonly rulesPath: string;
  private readonly sensitivePathPatterns: readonly string[];
  private readonly sensitiveFilePathPatterns: readonly RegExp[];
  private warnedUnknownMode = false;

  constructor(opts?: { steeringModesPath?: string; rulesPath?: string }) {
    this.steeringModesPath = opts?.steeringModesPath ?? DEFAULT_STEERING_MODES_PATH;
    this.rulesPath = opts?.rulesPath ?? DEFAULT_RULES_PATH;
    this.steeringModes = this.loadSteeringModes();
    this.policyBundle = this.loadPolicyBundle();
    this.sensitivePathPatterns = [
      ...this.policyBundle.zeroAccessPaths, ".env", "id_rsa", "credentials", ".pem", ".key",
    ];
    this.sensitiveFilePathPatterns = [...new Set([
      ...this.policyBundle.zeroAccessPaths, ".env", "id_rsa", "id_ed25519", "credentials", "*.pem", "*.key",
    ])].flatMap(pattern => {
      const compiled = sensitivePathPattern(pattern);
      return compiled ? [compiled] : [];
    });
    this.validateMode(process.env.EVOKORE_STEERING_MODE || "dev");
  }

  loadSteeringModes(): Record<string, SteeringMode> {
    try {
      const raw = fs.readFileSync(this.steeringModesPath, "utf-8");
      const parsed = JSON.parse(raw);
      const modes = parsed?.modes ?? parsed;
      if (!modes || typeof modes !== "object" || Array.isArray(modes) || !Object.hasOwn(modes, "dev")) throw new Error("Missing dev steering mode");
      for (const config of Object.values(modes) as SteeringMode[]) {
        if (!config || typeof config !== "object" || !Array.isArray(config.tools)
          || !config.tools.every(tool => typeof tool === "string") || typeof config.allow_writes !== "boolean") {
          throw new Error("Malformed steering mode");
        }
      }
      return modes as Record<string, SteeringMode>;
    } catch {
      console.error("[EVOKORE ComplianceChecker] Required steering policy is missing or invalid; startup refused.");
      throw new Error("Required steering policy is missing or invalid");
    }
  }

  loadPolicyBundle(): PolicyBundle {
    try {
      const raw = fs.readFileSync(this.rulesPath, "utf-8");
      if (!/^###\s+Zero-Access\b/im.test(raw) || !/^###\s+Deny\b/im.test(raw)) throw new Error("Missing enforcement sections");
      const headings = [...raw.matchAll(/^#{1,3}\s+(.+)$/gm)].map(m => m[1]);
      const fingerprint = crypto.createHash("sha256").update(raw).digest("hex").slice(0, 16);

      // Extract zero-access paths from a "Zero-Access" section
      const zeroAccessPaths = this.extractSectionTokens(raw, "Zero-Access");
      // Extract deny tools — only bare tool names (no shell chars like spaces)
      const denyItems = this.extractSectionTokens(raw, "Deny");
      const denyToolNames = denyItems.filter(t => !/[\s|&;]/.test(t));
      const denyCommandPatterns = denyItems.filter(t => /[\s|&;]/.test(t));
      const requireApprovalTools = this.extractSectionTokens(raw, "Require.Approval");

      if (!zeroAccessPaths.some(token => token.trim())
        || !denyItems.some(token => token.trim())
        || !requireApprovalTools.some(token => token.trim())) {
        throw new Error("Policy is missing required enforcement entries");
      }

      return { rulesSections: headings, fingerprint, zeroAccessPaths, denyToolNames, denyCommandPatterns, requireApprovalTools };
    } catch {
      console.error("[EVOKORE ComplianceChecker] Required RULES policy is missing or invalid; startup refused.");
      throw new Error("Required RULES policy is missing or invalid");
    }
  }

  /** Exact tool names parsed from the RULES.md Require-Approval section. */
  requiresListedApproval(toolName: string): boolean {
    return this.policyBundle.requireApprovalTools.includes(toolName);
  }

  private extractSectionTokens(raw: string, headingPattern: string): string[] {
    const re = new RegExp(`###\\s+${headingPattern}[\\s\\S]*?(?=###|---|$)`, "i");
    const section = raw.match(re)?.[0] ?? "";
    return [...section.matchAll(/`([^`]+)`/g)].map(m => m[1]);
  }

  // WRITE-CLASS tools — these are denied when allow_writes === false
  private static readonly WRITE_TOOLS = new Set([
    "Write", "Edit", "Bash", "MultiEdit",
    "replace_in_file", "write_file", "delete_file",
    "create_directory", "move_file"
  ]);

  // Mode family → tool name prefixes (conservative, explicit mapping)
  private static readonly MODE_TOOL_FAMILIES: Record<string, string[]> = {
    read: ["Read", "Glob", "Grep", "WebFetch", "WebSearch"],
    bash: ["Bash"],
    write: ["Write", "Edit"],
    skill_resolution: ["resolve_workflow", "search_skills", "get_skill_help", "execute_skill", "fetch_skill", "list_registry", "docs_architect", "skill_creator", "refresh_skills", "discover_tools"],
    nav_anchors: ["nav_get_map", "nav_read_anchor"],
    session_analytics: ["session_context_health", "session_analyze_replay", "session_work_ratio", "session_trust_report"],
    get_telemetry: ["get_telemetry", "reset_telemetry"],
    memory: ["memory_store", "memory_search", "memory_list"],
    claims: ["claim_acquire", "claim_release", "claim_list", "claim_sweep"],
    fleet: ["fleet_spawn", "fleet_claim", "fleet_release", "fleet_status"],
    worker: ["worker_dispatch", "worker_context"],
    // ARCH-AEP H3: orchestration_* was unlisted → treated as "proxied" and
    // always passed the family gate in every steering mode.
    orchestration: ["orchestration_start", "orchestration_stop", "orchestration_status"],
    hello: ["hello_world"],
  };

  private static familyKnown(toolName: string): boolean {
    for (const tools of Object.values(ComplianceChecker.MODE_TOOL_FAMILIES)) {
      if (tools.includes(toolName)) return true;
    }
    return false;
  }

  private validateMode(mode: string): boolean {
    if (Object.hasOwn(this.steeringModes, mode)) return true;
    if (!this.warnedUnknownMode) {
      console.warn("[EVOKORE ComplianceChecker] Unknown steering mode; tool execution is refused until configuration is corrected.");
      this.warnedUnknownMode = true;
    }
    return false;
  }

  /** Preserve the conservative policy for free-form and unknown tool arguments. */
  matchesSensitivePathPolicy(value: string): boolean {
    if (typeof value !== "string" || value.length === 0) return false;
    for (const pattern of this.sensitivePathPatterns) {
      if (value.includes(pattern)) return true;
    }
    return false;
  }

  /** Component-aware policy only for declared literal file paths and opened targets. */
  matchesSensitiveFilePathPolicy(value: string): boolean {
    if (typeof value !== "string" || value.length === 0) return false;
    for (const pattern of this.sensitiveFilePathPatterns) {
      if (pattern.test(value)) return true;
    }
    return false;
  }

  check(toolName: string, args: Record<string, unknown>, mode: string = "dev", metadata?: {readOnlyHint?: boolean; destructiveHint?: boolean}): ComplianceResult {
    const steeringMode = mode || "dev";
    const knownMode = this.validateMode(steeringMode);
    // 3. RULES.md deny list (exact tool name match)
    if (this.policyBundle.denyToolNames.includes(toolName)) {
      return { allowed: false, reason: `tool '${toolName}' denied by RULES.md policy`, steeringMode };
    }

    // 4. Bash command pattern check
    if (toolName === "Bash" || toolName === "bash") {
      const cmd = typeof args.command === "string" ? args.command : "";
      for (const pattern of this.policyBundle.denyCommandPatterns) {
        if (cmd.includes(pattern)) {
          return { allowed: false, reason: `command matches RULES.md deny pattern: '${pattern}'`, steeringMode };
        }
      }
    }

    // All modes enforce sensitive paths, including nested child-tool arguments.
    const literalFileField = toolName === "nav_get_map" || toolName === "nav_read_anchor"
      ? "path"
      : toolName === "session_context_health" ? "session_path" : undefined;
    const pending: unknown[] = [args];
    const visited = new Set<object>();
    let inspected = 0;
    while (pending.length) {
      if (++inspected > 10000) return { allowed: false, reason: "arguments exceed policy inspection limit", steeringMode };
      const value = pending.pop();
      if (typeof value === "string" && this.matchesSensitivePathPolicy(value)) {
        return { allowed: false, reason: "argument contains sensitive path pattern", steeringMode };
      }
      if (value && typeof value === "object") {
        if (visited.has(value)) return { allowed: false, reason: "arguments contain repeated or cyclic objects", steeringMode };
        visited.add(value);
        const children = Object.keys(value);
        if (children.length + pending.length > 10000) return { allowed: false, reason: "arguments exceed policy inspection limit", steeringMode };
        // Object.keys identifies this object's own enumerable string properties.
        const fields = value as Record<string, unknown>;
        for (const key of children) {
          const child = fields[key];
          // This field searches the indexed skill catalog; it never opens a
          // caller-selected path or executes the query. Mentions of process.env
          // or credential handling are ordinary search terms, not file access.
          // Keep the policy on other fields, nested objects and all other tools.
          if (value === args && toolName === "search_skills" && key === "query" && typeof child === "string") {
            if (++inspected > 10000) return { allowed: false, reason: "arguments exceed policy inspection limit", steeringMode };
            continue;
          }
          if (value === args && key === literalFileField && typeof child === "string") {
            if (++inspected > 10000) return { allowed: false, reason: "arguments exceed policy inspection limit", steeringMode };
            if (this.matchesSensitiveFilePathPolicy(child)) {
              return { allowed: false, reason: "argument contains sensitive path pattern", steeringMode };
            }
          } else {
            pending.push(child);
          }
        }
      }
    }
    if (!knownMode) return { allowed: false, reason: "unknown steering mode", steeringMode };
    const modeConfig = this.steeringModes[steeringMode];
    // 1. Write gate
    const knownWrite = [...ComplianceChecker.WRITE_TOOLS].some(name =>
      toolName === name || toolName.endsWith("_" + name) || toolName.endsWith("-" + name));
    const unknownFamily = !ComplianceChecker.familyKnown(toolName);
    if (!modeConfig.allow_writes && (knownWrite || metadata?.destructiveHint === true || metadata?.readOnlyHint === false || (unknownFamily && metadata?.readOnlyHint !== true))) {
      return { allowed: false, reason: `steering-mode '${steeringMode}' disallows write operations`, steeringMode };
    }

    // 2. Tool-family gate (only if mode lists specific tool families)
    if (modeConfig.tools && modeConfig.tools.length > 0) {
      const allowed = modeConfig.tools.some(family => {
        const familyTools = ComplianceChecker.MODE_TOOL_FAMILIES[family] ?? [];
        return familyTools.some(t => toolName === t || toolName.startsWith(t + "_") || toolName.endsWith("_" + t));
      });
      // Proxied tools (have double underscores or custom prefixes) — always pass the family gate
      const isProxied = toolName.includes("__") || toolName.includes("-") || !ComplianceChecker.familyKnown(toolName);
      if (!allowed && !isProxied) {
        return { allowed: false, reason: `tool '${toolName}' not permitted in steering-mode '${steeringMode}'`, steeringMode };
      }
    }


    return { allowed: true, steeringMode };
  }
}
