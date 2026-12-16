import fs from "fs/promises";
import type { Dirent } from "fs";
import path from "path";
import os from "os";
import { Tool } from "@modelcontextprotocol/sdk/types.js";
import {
  ConfinedReadError,
  MAX_CONFINED_FILE_BYTES,
  iterateBoundedLines,
  pathKey,
  statConfinedFile,
} from "./confinedRead";
import { TrustLedger } from "./TrustLedger";
import { namespacedSessionId } from "./stateNamespace";
import {
  resolveModelProfile,
  resolveCompactPcts,
  ModelProfile,
  CompactPcts,
} from "./ModelProfile";
import { resolveAllSessionsDirs, resolveSessionsDir } from "./SessionManifest";
import { isLegitimatelyMissingStateFile } from "./stateFileStatus";
import { getBuildProvenance } from "./BuildProvenance";

/**
 * A session directory that exists (or should) but cannot be listed: EACCES, ENOTDIR, EIO, or the Windows ENOENT for a
 * child beneath a regular file. Reporting that as "no sessions" would present an unavailable store as an empty one.
 */
export class SessionDirectoryError extends Error {
  constructor(message: string, readonly code: string | undefined, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "SessionDirectoryError";
  }
}

/**
 * The names in `dir`, or null when the directory is legitimately absent (ENOENT with an existing directory ancestor,
 * via isLegitimatelyMissingStateFile). Every other failure throws SessionDirectoryError. `expose` is false for
 * owner-confined listings, whose message must not reveal storage paths.
 */
async function readDirectoryOrAbsent(dir: string, expose: boolean): Promise<string[] | null> {
  try {
    return await fs.readdir(dir);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT" && isLegitimatelyMissingStateFile(dir)) return null;
    const detail = error instanceof Error ? error.message : String(error);
    throw new SessionDirectoryError(
      expose ? `Cannot list session directory ${dir}: ${code ?? "unknown error"}: ${detail}` : "Owner session storage is unavailable",
      code,
      { cause: error },
    );
  }
}

/**
 * A per-file failure while listing session files. A file that vanished between readdir and open (ENOENT under an
 * existing directory) is skipped, and so is one the confinement policy refuses (ConfinedReadError, which the caller
 * handles). Any other filesystem failure (EACCES, EPERM, EBUSY, EMFILE, EIO) is an unavailable store member, not an
 * absent file, and is reported like an unlistable directory instead of being dropped from the totals.
 */
function skipVanishedOrThrow(error: unknown, full: string, expose: boolean): void {
  if (error instanceof ConfinedReadError) return;
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === "ENOENT" && isLegitimatelyMissingStateFile(full)) return;
  const detail = error instanceof Error ? error.message : String(error);
  throw new SessionDirectoryError(
    expose ? `Cannot read session file ${full}: ${code ?? "unknown error"}: ${detail}` : "Owner session storage is unavailable",
    code,
    { cause: error },
  );
}

// P0-2 (CA-01/02/03, F-02/F-11): pricing, window size, and usage-field shape
// are model facts (ModelProfile), not analytics constants. The default profile
// reproduces the previous Sonnet constants exactly.
const DEFAULT_CLAUDE_PROJECTS_DIR = path.join(os.homedir(), ".claude", "projects");
// Number of turns used for the "next 100 turns" USD projection.
const USD_PROJECTED_TURNS = 100;
type AnalyticsArgs = {session_id?: string; session_path?: string; project_filter?: string; repository_filter?: string; start_time?: string | number; end_time?: string | number; days_back?: number; time_window?: string; min_tool_calls?: number; threshold_pct?: number};

interface EventWindow {
  start: number | null;
  end: number;
  basis: "explicit_start" | "days_back" | "all_history";
}

interface StreamCoverage {
  files_read: number;
  files_missing: number;
  nonempty_lines: number;
  parsed_entries: number;
  parse_exclusions: number;
  shape_exclusions: number;
  untimed_exclusions: number;
  before_start: number;
  at_or_after_end: number;
  selected_entries: number;
  timestamp_encodings: Record<string, number>;
  first_event_time: string | null;
  last_event_time: string | null;
  first_selected_time: string | null;
  last_selected_time: string | null;
}

interface SourceCoverage {
  source: string;
  status: "observed" | "absent";
  candidate_replay_files: number;
  file_exclusions: Record<string, number>;
  replay: StreamCoverage;
  evidence: StreamCoverage;
  metadata: StreamCoverage;
  recorded_profiles: string[];
  recorded_builds: string[];
}

interface SessionMetadata {
  canonicalRepoRoot?: string | null;
  workspaceRoot?: string | null;
  repoName?: string | null;
  project?: string | null;
  purpose?: string | null;
  source: "manifest" | "legacy_snapshot" | "manifest+legacy_snapshot" | "missing";
  fieldSources?: Record<string, "manifest" | "legacy_snapshot">;
}

interface ToolObservation {
  total: number;
  adjacency_total: number;
  longest_streak: number;
  retry_after_failure_count: number;
  failed_retry_count: number;
}

interface AnalyticsSession {
  session_id: string;
  source: string;
  repository_family: string | null;
  identity_basis: string;
  filter_basis: string;
  purpose: string | null;
  metadata_sources?: Record<string, "manifest" | "legacy_snapshot">;
  replay_entries: number;
  evidence_entries: number;
  evidence_status: "observed" | "missing";
  accepted_deliverables: number;
  tools: Map<string, ToolObservation>;
  tool_calls: number;
  failed_calls: number;
}

class AnalyticsArgumentError extends Error {}

const analyticsWindowProperties = {
  project_filter: { type: "string", description: "Exact recorded repository/project/workspace identity. Legacy filename substring fallback is used only without identity metadata and is labeled in results." },
  repository_filter: { type: "string", description: "Exact recorded canonical repository root (or its basename). Requires canonicalRepoRoot metadata; never uses filename fallback." },
  start_time: { type: ["string", "number"], description: "Inclusive event-time start: ISO 8601 with timezone or Unix milliseconds. Overrides days_back." },
  end_time: { type: ["string", "number"], description: "Exclusive event-time end: ISO 8601 with timezone or Unix milliseconds. Defaults to now; anchors days_back when start_time is omitted." },
  days_back: { type: "number", minimum: 0, description: "Event-time lookback from end_time (default 30). 0 means all retained history up to end_time. Ignored with start_time.", default: 30 },
};

interface ContextTokens {
  cache_read: number;
  cache_creation: number;
  input: number;
  output: number;
  total_estimated: number;
}

interface UsageSnapshot {
  cache_read: number;
  cache_creation: number;
  input: number;
  output: number;
  timestamp: string | null;
  turnCount: number;
  /** Mean inter-turn context growth (usage-bearing turns only). 0 if <2 samples. */
  growthPerTurn?: number;
}

/**
 * SessionAnalyticsManager exposes context pressure and descriptive analytics over Claude Code
 * session files and EVOKORE replay/evidence JSONL artifacts.
 *
 * Tools:
 * - `session_context_health`: current context pressure + compact suggestions
 * - `session_analyze_replay`: tool usage frequency + retry signals
 * - `session_work_ratio`: evidence-to-replay ratio per session
 *
 * All JSONL reads stream line-by-line via `readline` for memory safety.
 */
export class SessionAnalyticsManager {
  private readonly profile: ModelProfile;
  private readonly compactPcts: CompactPcts;

  constructor() {
    // Resolved at construction so env overrides (EVOKORE_MODEL_PROFILE, the
    // EVOKORE_COMPACT_*_PCT ratios, EVOKORE_CONTEXT_WINDOW) apply per process.
    this.profile = resolveModelProfile();
    this.compactPcts = resolveCompactPcts();
  }

  getTools(): Tool[] {
    return [
      {
        name: "session_context_health",
        description:
          "Report current session context pressure: cache read/create tokens, per-turn USD cost, projected cost for next 100 turns, and whether /compact is suggested. Auto-detects the most recently active Claude Code session if no path is provided.",
        inputSchema: {
          type: "object" as const,
          properties: {
            session_path: {
              type: "string",
              description:
                "Optional path to a regular session JSONL file inside the repository, the process workspace, an EVOKORE sessions directory, or the Claude projects directory. If omitted, auto-detects the most recently modified session in the Claude projects directory.",
            },
          },
          required: [],
        },
        annotations: {
          title: "Session Context Health",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      } as Tool,
      {
        name: "session_analyze_replay",
        description:
          "Analyze event-time-selected EVOKORE replay/evidence logs: tool frequency, same-tool adjacency, longest streaks, and retries supported by matching full arguments and a recorded prior failure. Includes source coverage and exclusions.",
        inputSchema: {
          type: "object" as const,
          properties: {
            ...analyticsWindowProperties,
            min_tool_calls: {
              type: "number",
              minimum: 0,
              description: "Minimum selected tool calls (default 5); short sessions with explicit recorded failures are retained. Use 0 to include all timed tool sessions.",
              default: 5,
            },
          },
          required: [],
        },
        annotations: {
          title: "Analyze Session Replay",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      } as Tool,
      {
        name: "session_work_ratio",
        description:
          "Describe event-time-selected evidence/replay density with session purpose and coverage. Density does not measure useful work, quality, acceptance, or abandonment; read-only deliverables may have little hook evidence. Legacy tool name retained.",
        inputSchema: {
          type: "object" as const,
          properties: {
            ...analyticsWindowProperties,
            threshold_pct: {
              type: "number",
              minimum: 0,
              description: "List sessions whose descriptive evidence density falls below this threshold (default 10); this is an investigation lead, not a work or quality verdict.",
              default: 10,
            },
          },
          required: [],
        },
        annotations: {
          title: "Session Work Ratio",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      } as Tool,
      {
        name: "session_trust_report",
        title: "Session Trust Report",
        description:
          "Returns per-agent trust scores, tiers, and multipliers for the current session.",
        inputSchema: {
          type: "object" as const,
          properties: {
            session_id: {
              type: "string",
              description:
                "Session ID to report trust for (defaults to 'default' when omitted).",
            },
          },
          required: [],
        },
        annotations: {
          title: "Session Trust Report",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      } as Tool,
    ];
  }

  isSessionAnalyticsTool(name: string): boolean {
    return (
      name === "session_context_health" ||
      name === "session_analyze_replay" ||
      name === "session_work_ratio" ||
      name === "session_trust_report"
    );
  }

  async handleToolCall(toolName: string, args: AnalyticsArgs, namespace?: string) {
    const ownerSafe = (result: any) => namespace !== undefined && result?.isError
      ? { isError: true, content: [{ type: "text", text: "Owner session storage is unavailable" }] }
      : result;
    let roots: string[] | undefined;
    if (namespace !== undefined && toolName !== "session_trust_report") {
      try { roots = await this.ownerSessionRoots(namespace); }
      catch { return {isError: true, content: [{type: "text", text: "Owner session storage is unavailable"}]}; }
    }
    try {
      if (toolName === "session_context_health") {
        return ownerSafe(await this.handleContextHealth(args, roots));
      }
      if (toolName === "session_analyze_replay") {
        return ownerSafe(await this.handleAnalyzeReplay(args, roots));
      }
      if (toolName === "session_work_ratio") {
        return ownerSafe(await this.handleWorkRatio(args, roots));
      }
    } catch (error) {
      // Owner paths and namespace identifiers must never escape via companion
      // diagnostics, including nonregular/redirected/oversized/overlong inputs.
      if (namespace !== undefined && !(error instanceof AnalyticsArgumentError)) {
        return ownerSafe({ isError: true });
      }
      // An unlistable session directory is reported to the caller, never folded into "no sessions found".
      if (error instanceof SessionDirectoryError || error instanceof ConfinedReadError || error instanceof AnalyticsArgumentError) {
        return { isError: true, content: [{ type: "text", text: error.message }] };
      }
      throw error;
    }
    if (toolName === "session_trust_report") {
      return this.handleTrustReport(args, namespace);
    }
    return null;
  }

  /** HTTP owners never inherit shared, extra, workspace, or Claude roots. */
  private async ownerSessionRoots(namespace: string): Promise<string[]> {
    if (!/^[a-f0-9]{64}$/.test(namespace)) throw new Error("Invalid internal owner");
    try {
      // Canonicalize the operator-selected sessions root first (macOS /var
      // and symlinked homes are legitimate), but never adopt owner redirects.
      const base = path.join(await fs.realpath(resolveSessionsDir()), "owners");
      const directory = path.join(base, namespace);
      const canonicalBase = await fs.realpath(base);
      const canonical = await fs.realpath(directory);
      if (canonicalBase !== base || canonical !== directory) throw new Error("Owner root is redirected");
      if (!(await fs.stat(canonical)).isDirectory()) throw new Error("Owner root is not a directory");
      return [canonical];
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
      throw error;
    }
  }

  // ---- session_trust_report ----

  private async handleTrustReport(args: AnalyticsArgs, namespace?: string) {
    const sessionId: string = (args && typeof args.session_id === "string" && args.session_id)
      ? args.session_id
      : (process.env.EVOKORE_SESSION_ID || "default");
    const ledger = new TrustLedger(namespacedSessionId(namespace, sessionId));
    const report = ledger.getTrustReport();
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({ session_id: sessionId, ...report }, null, 2),
        },
      ],
    };
  }

  // ---- session_context_health ----

  private async handleContextHealth(args: AnalyticsArgs, roots?: string[]) {
    let sessionPath: string | undefined = args?.session_path;

    if (!sessionPath) {
      let autodetected: string | null;
      try { autodetected = await this.autoDetectSessionFile(roots); }
      catch (err) {
        if (err instanceof ConfinedReadError) return { isError: true, content: [{ type: "text", text: err.message }] };
        throw err;
      }
      if (!autodetected) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: roots === undefined
                ? `No session file found. Searched ${process.env.EVOKORE_CLAUDE_PROJECTS_DIR || DEFAULT_CLAUDE_PROJECTS_DIR}. Provide an explicit session_path or ensure Claude Code has created a session.`
                : "No session file found in your owner storage. Provide an explicit session_path within your session storage.",
            },
          ],
        };
      }
      sessionPath = autodetected;
    }

    let usage: UsageSnapshot | null;
    try {
      usage = await this.readLastUsage(sessionPath, roots);
    } catch (err) {
      const message = err instanceof ConfinedReadError
        ? err.message
        : `Failed to read ${sessionPath}: ${err instanceof Error ? err.message : String(err)}`;
      const text = err instanceof ConfinedReadError && err.code === "ENOENT_IN_ROOT"
        ? `Session file not found: ${sessionPath}`
        : message;
      return {
        isError: true,
        content: [{ type: "text", text }],
      };
    }
    if (!usage) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `No usage data found in session file: ${sessionPath}. The session may be empty or malformed.`,
          },
        ],
      };
    }

    const contextTokens: ContextTokens = {
      cache_read: usage.cache_read,
      cache_creation: usage.cache_creation,
      input: usage.input,
      output: usage.output,
      total_estimated:
        usage.cache_read + usage.cache_creation + usage.input + usage.output,
    };

    const pricing = this.profile.pricing;
    const costPerTurnUsd = pricing
      ? (usage.cache_read * pricing.cacheReadPerMtok +
          usage.cache_creation * pricing.cacheCreatePerMtok +
          usage.input * pricing.inputPerMtok +
          usage.output * pricing.outputPerMtok) /
        1_000_000
      : 0;

    const projected = costPerTurnUsd * USD_PROJECTED_TURNS;

    const { suggested, reason } = this.computeCompactSuggestion(contextTokens.total_estimated);

    // P0-2: headline context-pressure metrics are window-relative so the
    // readout is meaningful on any model window and independent of USD.
    const windowTokens = this.profile.contextWindowTokens;
    const contextFillPct =
      windowTokens > 0
        ? Math.round((contextTokens.total_estimated / windowTokens) * 1000) / 10
        : 0;
    // Prefer measured inter-turn growth; fall back to last-total / turns only
    // when we have a single usage sample (no delta possible).
    const tokenGrowthPerTurn =
      typeof usage.growthPerTurn === "number" && usage.growthPerTurn > 0
        ? usage.growthPerTurn
        : usage.turnCount === 1
          ? Math.round(contextTokens.total_estimated * 10) / 10
          : 0;
    const strongThreshold = (windowTokens * this.compactPcts.strong) / 100;
    const projectedTurnsToCompact =
      tokenGrowthPerTurn > 0
        ? Math.max(0, Math.ceil((strongThreshold - contextTokens.total_estimated) / tokenGrowthPerTurn))
        : null;

    const totalCacheInputs = usage.cache_read + usage.cache_creation + usage.input;
    const cacheHitRate =
      totalCacheInputs > 0
        ? Math.round((usage.cache_read / totalCacheInputs) * 1000) / 10
        : 0;

    const parsed = path.parse(sessionPath);
    const result = {
      session_id: parsed.name,
      session_file: sessionPath,
      turn_count: usage.turnCount,
      context_fill_pct: contextFillPct,
      token_growth_per_turn: tokenGrowthPerTurn,
      projected_turns_to_compact: projectedTurnsToCompact,
      context_tokens: contextTokens,
      cost_per_turn_usd: Math.round(costPerTurnUsd * 10000) / 10000,
      projected_cost_next_100_turns_usd: Math.round(projected * 100) / 100,
      compact_suggested: suggested,
      compact_reason: reason,
      cache_hit_rate_pct: cacheHitRate,
      last_turn_timestamp: usage.timestamp,
    };

    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    };
  }

  private computeCompactSuggestion(total: number): { suggested: boolean; reason: string } {
    const windowTokens = this.profile.contextWindowTokens;
    const kWindow = Math.round(windowTokens / 1000);
    const strong = (windowTokens * this.compactPcts.strong) / 100;
    const recommended = (windowTokens * this.compactPcts.recommended) / 100;
    const consider = (windowTokens * this.compactPcts.consider) / 100;
    const pctOf = (t: number) =>
      windowTokens > 0 ? Math.round((t / windowTokens) * 1000) / 10 : 0;
    if (total > strong) {
      return {
        suggested: true,
        reason: `Context at ${pctOf(total)}% of the ${kWindow}K window. /compact strongly recommended.`,
      };
    }
    if (total > recommended) {
      return {
        suggested: true,
        reason: `Context at ${pctOf(total)}% of the ${kWindow}K window. /compact recommended.`,
      };
    }
    if (total > consider) {
      return {
        suggested: true,
        reason: `Context at ${pctOf(total)}% of the ${kWindow}K window. Consider /compact if the session continues.`,
      };
    }
    return { suggested: false, reason: "Context well below compact threshold." };
  }

  private async autoDetectSessionFile(roots?: string[]): Promise<string | null> {
    const claudeProjectsDir =
      process.env.EVOKORE_CLAUDE_PROJECTS_DIR || DEFAULT_CLAUDE_PROJECTS_DIR;
    let projectDirs: string[];
    if (roots !== undefined) {
      projectDirs = roots;
    } else {
      let entries: Dirent[];
      try {
        entries = await fs.readdir(claudeProjectsDir, { withFileTypes: true });
      } catch (error) {
        // No Claude projects directory yet is a legitimate "nothing detected"; anything else is an unavailable store.
        if ((error as NodeJS.ErrnoException)?.code === "ENOENT" && isLegitimatelyMissingStateFile(claudeProjectsDir)) return null;
        const code = (error as NodeJS.ErrnoException)?.code;
        throw new SessionDirectoryError(
          `Cannot list session directory ${claudeProjectsDir}: ${code ?? "unknown error"}: ${error instanceof Error ? error.message : String(error)}`,
          code,
          { cause: error },
        );
      }
      projectDirs = entries.filter((e) => e.isDirectory()).map((e) => path.join(claudeProjectsDir, e.name));
    }

    let best: { file: string; mtime: number } | null = null;
    for (const dir of projectDirs) {
      const files = await readDirectoryOrAbsent(dir, roots === undefined);
      if (files === null) continue;
      for (const f of files) {
        if (!f.endsWith(".jsonl")) continue;
        if (roots !== undefined && f.endsWith("-evidence.jsonl")) continue;
        const full = path.join(dir, f);
        try {
          const stat = await statConfinedFile(full, roots);
          if (!stat.isFile() || stat.size > MAX_CONFINED_FILE_BYTES) continue;
          const mtime = stat.mtimeMs;
          if (!best || mtime > best.mtime) {
            best = { file: full, mtime };
          }
        } catch (error) {
          // A confinement refusal is classified first (skip, warn or throw); every other failure is a vanished file or an
          // unavailable store member (skipVanishedOrThrow).
          skipListedFile(error, full, roots, "session autodetect");
          skipVanishedOrThrow(error, full, roots === undefined);
        }
      }
    }
    return best ? best.file : null;
  }

  private async readLastUsage(sessionPath: string, roots?: string[]): Promise<UsageSnapshot | null> {
    let lastUsage: UsageSnapshot | null = null;
    // Count only usage-bearing turns (assistant rows with message.usage), not
    // every JSONL line — ARCH-AEP Agent 03 growth-metric fix.
    let usageTurnCount = 0;
    let prevTotalEstimated = 0;
    let growthSum = 0;
    let growthSamples = 0;

    for await (const line of iterateBoundedLines(sessionPath, roots)) {
      if (!line.trim()) continue;
      let obj: any;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      const usage = obj?.message?.usage;
      if (usage && typeof usage === "object") {
        // P0-2 (CA-04): field mapping follows the model profile — Anthropic
        // JSONL (cache_read_input_tokens/...) vs OpenAI-compat (DeepSeek:
        // prompt_cache_hit_tokens / prompt_cache_miss_tokens / prompt_tokens /
        // completion_tokens).
        lastUsage =
          this.profile.usageFieldShape === "openai"
            ? {
                cache_read: toNum(usage.prompt_cache_hit_tokens),
                cache_creation: toNum(usage.prompt_cache_miss_tokens),
                // DeepSeek/OpenAI `prompt_tokens` already subsumes
                // cache hit + miss. Subtract them so the canonical
                // context_tokens stay disjoint (matching the Anthropic basis)
                // and total_estimated is not double-counted.
                input: Math.max(
                  0,
                  toNum(usage.prompt_tokens) -
                    toNum(usage.prompt_cache_hit_tokens) -
                    toNum(usage.prompt_cache_miss_tokens)
                ),
                output: toNum(usage.completion_tokens),
                timestamp: typeof obj.timestamp === "string" ? obj.timestamp : null,
                turnCount: 0,
              }
            : {
                cache_read: toNum(usage.cache_read_input_tokens),
                cache_creation: toNum(usage.cache_creation_input_tokens),
                input: toNum(usage.input_tokens),
                output: toNum(usage.output_tokens),
                timestamp: typeof obj.timestamp === "string" ? obj.timestamp : null,
                turnCount: 0,
              };
        usageTurnCount++;
        const totalEst =
          lastUsage.cache_read +
          lastUsage.cache_creation +
          lastUsage.input +
          lastUsage.output;
        if (usageTurnCount > 1) {
          growthSum += Math.max(0, totalEst - prevTotalEstimated);
          growthSamples++;
        }
        prevTotalEstimated = totalEst;
      }
    }
    const turnCount = usageTurnCount;
    // Average inter-turn growth; single-turn sessions have no delta sample.
    const averageGrowthPerTurn =
      growthSamples > 0
        ? Math.round((growthSum / growthSamples) * 10) / 10
        : 0;

    if (lastUsage) {
      lastUsage.turnCount = turnCount;
      lastUsage.growthPerTurn = averageGrowthPerTurn;
    }
    return lastUsage;
  }

  // ---- Replay and evidence analytics ----

  private resolveEventWindow(args: AnalyticsArgs): EventWindow {
    if (args.time_window !== undefined) {
      throw new AnalyticsArgumentError("time_window is unsupported; use start_time/end_time or days_back.");
    }
    const endpoint = (value: unknown, name: string) => {
      const parsed = parseEventTime(value);
      if (!parsed) throw new AnalyticsArgumentError(`${name} must be Unix milliseconds or an ISO 8601 timestamp with timezone.`);
      return parsed.ms;
    };
    const end = args.end_time === undefined ? Date.now() : endpoint(args.end_time, "end_time");
    if (args.start_time !== undefined) {
      const start = endpoint(args.start_time, "start_time");
      if (start >= end) throw new AnalyticsArgumentError("start_time must be earlier than end_time.");
      return { start, end, basis: "explicit_start" };
    }
    const days = args.days_back ?? 30;
    if (typeof days !== "number" || !Number.isFinite(days) || days < 0) {
      throw new AnalyticsArgumentError("days_back must be a finite non-negative number (0 means all retained history).");
    }
    const start = days === 0 ? null : end - days * 86_400_000;
    if (start !== null && !Number.isFinite(new Date(start).getTime())) {
      throw new AnalyticsArgumentError("days_back produces an out-of-range start_time.");
    }
    return { start, end, basis: days === 0 ? "all_history" : "days_back" };
  }

  private windowResult(window: EventWindow) {
    return {
      start_time: window.start === null ? null : new Date(window.start).toISOString(),
      end_time: new Date(window.end).toISOString(),
      start_inclusive: true,
      end_exclusive: true,
      basis: window.basis,
      timestamp_units: "Unix milliseconds or ISO 8601 with timezone; never inferred seconds",
    };
  }

  private async handleAnalyzeReplay(args: AnalyticsArgs, roots?: string[]) {
    const window = this.resolveEventWindow(args);
    const minCalls = args.min_tool_calls ?? 5;
    if (typeof minCalls !== "number" || !Number.isFinite(minCalls) || minCalls < 0) throw new AnalyticsArgumentError("min_tool_calls must be a finite non-negative number.");
    const scan = await this.collectAnalytics(args, window, roots);
    const sessions = scan.sessions.filter(s => s.tool_calls > 0 && (s.tool_calls >= minCalls || s.failed_calls > 0));
    const tools = new Map<string, ToolObservation>();
    let totalCalls = 0;
    for (const session of sessions) {
      totalCalls += session.tool_calls;
      for (const [tool, observation] of session.tools) {
        const aggregate = tools.get(tool) ?? emptyToolObservation();
        aggregate.total += observation.total;
        aggregate.adjacency_total += observation.adjacency_total;
        aggregate.longest_streak = Math.max(aggregate.longest_streak, observation.longest_streak);
        aggregate.retry_after_failure_count += observation.retry_after_failure_count;
        aggregate.failed_retry_count += observation.failed_retry_count;
        tools.set(tool, aggregate);
      }
    }
    const zeroEvidence = sessions.filter(s => s.evidence_entries === 0).length;
    const toolFrequency = Object.fromEntries([...tools].map(([tool, observation]) => [tool, {
      ...observation,
      pct: totalCalls ? Math.round(observation.total / totalCalls * 1000) / 10 : 0,
      consecutive_repeats: observation.adjacency_total,
    }]));
    const result = {
      sessions_analyzed: sessions.length,
      sessions_below_min_tool_calls: scan.sessions.length - sessions.length,
      short_failure_sessions_retained: sessions.filter(s => s.tool_calls < minCalls && s.failed_calls > 0).length,
      period: `${window.start === null ? "all retained history" : new Date(window.start).toISOString()} to ${new Date(window.end).toISOString()}`,
      window: this.windowResult(window),
      tool_frequency: toolFrequency,
      same_tool_adjacency: [...tools].filter(([, s]) => s.adjacency_total > 0).map(([tool, s]) => ({
        tool, adjacency_total: s.adjacency_total, longest_streak: s.longest_streak,
        interpretation: "Same-tool neighbors in recorded file order within one session; arguments may differ. No failure or inefficiency is inferred.",
      })),
      retry_signals: [...tools].filter(([, s]) => s.retry_after_failure_count > 0).map(([tool, s]) => ({
        tool, retry_after_failure_count: s.retry_after_failure_count, failed_retry_count: s.failed_retry_count,
        consecutive_count: s.retry_after_failure_count,
        interpretation: "Adjacent calls with identical complete recorded arguments after an explicit failure; failed_retry_count also requires the following call to fail. Truncated summaries are not argument evidence.",
      })),
      sessions: sessions.map(({ tools: _tools, ...session }) => session),
      repository_families: this.repositoryFamilies(sessions),
      sessions_with_zero_evidence: zeroEvidence,
      sessions_with_zero_evidence_pct: sessions.length ? Math.round(zeroEvidence / sessions.length * 1000) / 10 : null,
      coverage: scan.coverage,
      message: sessions.length ? "Observations only; acceptance and task quality require purpose and deliverable evidence." : "No replay files found with qualifying timed calls; coverage and task outcomes are unknown.",
    };
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
  }

  private async handleWorkRatio(args: AnalyticsArgs, roots?: string[]) {
    const window = this.resolveEventWindow(args);
    const threshold = args.threshold_pct ?? 10;
    if (typeof threshold !== "number" || !Number.isFinite(threshold) || threshold < 0) {
      throw new AnalyticsArgumentError("threshold_pct must be a finite non-negative number.");
    }
    const scan = await this.collectAnalytics(args, window, roots);
    const sessions = scan.sessions.map(({ tools: _tools, ...session }) => {
      const density = Math.round(session.evidence_entries / session.replay_entries * 1000) / 10;
      return {
        ...session,
        evidence_density_pct: density,
        work_ratio_pct: density,
        acceptance: session.accepted_deliverables > 0 ? "recorded" : "unknown",
        interpretation: "Evidence-hook capture density, not useful work, quality, or abandonment. Read-only reports can be accepted without edits or commits; acceptance requires explicit deliverable evidence.",
      };
    });
    const ratios = sessions.map(s => s.evidence_density_pct).sort((a, b) => a - b);
    const middle = Math.floor(ratios.length / 2);
    const median = ratios.length === 0 ? null : ratios.length % 2 ? ratios[middle] : Math.round((ratios[middle - 1] + ratios[middle]) * 5) / 10;
    const lowDensity = sessions.filter(s => s.evidence_density_pct < threshold).map(s => ({
      ...s, diagnosis: "Below the requested capture-density threshold. Review session purpose, deliverables, and instrumentation coverage before drawing conclusions.",
    }));
    const result = {
      sessions_scored: sessions.length,
      window: this.windowResult(window),
      sessions,
      repository_families: this.repositoryFamilies(scan.sessions),
      median_evidence_density_pct: median,
      median_work_ratio_pct: median,
      low_density_sessions: lowDensity,
      flagged_sessions: lowDensity,
      high_efficiency_sessions: [],
      compatibility: "work_ratio_pct, median_work_ratio_pct and flagged_sessions are deprecated density aliases. high_efficiency_sessions is retained empty; density cannot establish efficiency.",
      improvement_signal: sessions.length ? "Descriptive capture density only; purpose and accepted deliverables determine task outcomes." : "No replay files found with timed entries in the requested window; coverage and outcomes are unknown.",
      coverage: scan.coverage,
    };
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
  }

  private repositoryFamilies(sessions: AnalyticsSession[]) {
    const families = new Map<string, number>();
    for (const session of sessions) {
      if (session.repository_family) families.set(session.repository_family, (families.get(session.repository_family) ?? 0) + 1);
    }
    return [...families].map(([repository_family, session_count]) => ({ repository_family, session_count }));
  }

  /** All members, including metadata companions, use the same bounded, descriptor-verified reader. */
  private async readAnalyticsStream(
    file: string, window: EventWindow, source: SourceCoverage, kind: "replay" | "evidence" | "metadata",
    visit: (entry: Record<string, any> | null) => void, roots?: string[],
  ): Promise<boolean> {
    const coverage = source[kind];
    try {
      for await (const line of iterateBoundedLines(file, roots)) {
        if (!line.trim()) continue;
        coverage.nonempty_lines++;
        let entry: Record<string, any>;
        try { entry = JSON.parse(line); }
        catch { coverage.parse_exclusions++; visit(null); continue; }
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
          coverage.shape_exclusions++; visit(null); continue;
        }
        coverage.parsed_entries++;
        const field = entry.ts !== undefined ? "ts" : entry.timestamp !== undefined ? "timestamp" : "invocation_ts";
        const timestamp = parseEventTime(entry[field]);
        if (!timestamp) { coverage.untimed_exclusions++; visit(null); continue; }
        const encoding = `${field}:${timestamp.encoding}`;
        coverage.timestamp_encodings[encoding] = (coverage.timestamp_encodings[encoding] ?? 0) + 1;
        recordWatermark(coverage, timestamp.ms, false);
        if (window.start !== null && timestamp.ms < window.start) { coverage.before_start++; visit(null); continue; }
        if (timestamp.ms >= window.end) { coverage.at_or_after_end++; visit(null); continue; }
        coverage.selected_entries++;
        recordWatermark(coverage, timestamp.ms, true);
        recordProvenance(source, entry);
        visit(entry);
      }
      coverage.files_read++;
      return true;
    } catch (error) {
      if (error instanceof ConfinedReadError && error.code === "ENOENT_IN_ROOT") {
        coverage.files_missing++;
        return false;
      }
      if (error instanceof ConfinedReadError && error.code === "UNAVAILABLE") skipListedFile(error, file, roots, "analytics read");
      // Never convert denied, oversized, redirected, unavailable, or unverified reads to zero telemetry.
      throw error;
    }
  }

  private async readSessionMetadata(file: string, window: EventWindow, source: SourceCoverage, roots?: string[]): Promise<SessionMetadata> {
    const metadata: SessionMetadata = { source: "missing", fieldSources: {} };
    const keys = ["canonicalRepoRoot", "workspaceRoot", "repoName", "project", "purpose"] as const;
    const assign = (value: Record<string, any>, basis: "manifest" | "legacy_snapshot", fillOnly = false) => {
      for (const key of keys) {
        // An explicit manifest clear is authoritative. It must not resurrect a
        // stale legacy purpose or repository identity during migration.
        if (Object.prototype.hasOwnProperty.call(value, key) && value[key] === null && (!fillOnly || metadata[key] === undefined)) {
          metadata[key] = null;
          metadata.fieldSources![key] = basis;
          continue;
        }
        if (typeof value[key] === "string" && value[key].trim() && (!fillOnly || metadata[key] === undefined)) {
          metadata[key] = value[key].trim();
          metadata.fieldSources![key] = basis;
        }
      }
      const bases = new Set(Object.values(metadata.fieldSources!));
      metadata.source = bases.size > 1 ? "manifest+legacy_snapshot" : bases.has("manifest") ? "manifest" : bases.has("legacy_snapshot") ? "legacy_snapshot" : "missing";
      recordProvenance(source, value);
    };
    // Identity/purpose initialization before the window still belongs to a session active inside it.
    await this.readAnalyticsStream(file.replace(/-replay\.jsonl$/, ".jsonl"), { ...window, start: null }, source, "metadata", entry => {
      if (!entry) return;
      if (["session_initialized", "purpose_recorded", "__snapshot__"].includes(entry.type) && entry.payload && typeof entry.payload === "object") assign(entry.payload, "manifest");
    }, roots);
    if (keys.every(key => metadata[key] !== undefined)) return metadata;
    // Legacy folded state is a single JSON document, potentially pretty-printed. It has no historical as-of guarantee.
    let document = "";
    try {
      for await (const line of iterateBoundedLines(file.replace(/-replay\.jsonl$/, ".json"), roots)) document += line + "\n";
      source.metadata.files_read++;
      source.metadata.nonempty_lines += document.split("\n").filter(line => line.trim()).length;
      try {
        const snapshot = JSON.parse(document);
        if (snapshot && typeof snapshot === "object" && !Array.isArray(snapshot)) {
          source.metadata.parsed_entries++;
          assign(snapshot, "legacy_snapshot", true);
        } else source.metadata.shape_exclusions++;
      } catch { source.metadata.parse_exclusions++; }
    } catch (error) {
      if (error instanceof ConfinedReadError && error.code === "ENOENT_IN_ROOT") source.metadata.files_missing++;
      else {
        if (error instanceof ConfinedReadError && error.code === "UNAVAILABLE") skipListedFile(error, file, roots, "metadata read");
        throw error;
      }
    }
    return metadata;
  }

  private async collectAnalytics(args: AnalyticsArgs, window: EventWindow, roots?: string[]) {
    for (const filter of [args.project_filter, args.repository_filter]) {
      if (filter !== undefined && (typeof filter !== "string" || !filter.trim())) throw new AnalyticsArgumentError("Identity filters must be non-empty strings.");
    }
    const sources: SourceCoverage[] = [];
    const files = await this.listSessionFiles("replay", undefined, 0, roots, sources);
    const sessions: AnalyticsSession[] = [];
    let metadataMatches = 0;
    let legacyMatches = 0;
    let filteredOut = 0;
    for (const file of files) {
      const source = sources.find(s => s.source === (roots === undefined ? path.dirname(file) : "owner-storage"))!;
      const metadata = await this.readSessionMetadata(file, window, source, roots);
      const canonicalRoot = metadata.canonicalRepoRoot ? identityKey(metadata.canonicalRepoRoot) : null;
      const family = canonicalRoot && (/^[a-z]:\//i.test(canonicalRoot) || canonicalRoot.startsWith("/")) ? canonicalRoot : null;
      const aliases = [metadata.canonicalRepoRoot, metadata.workspaceRoot, metadata.repoName, metadata.project].filter((s): s is string => !!s);
      const matches = (filter: string, values: string[]) => values.some(value => {
        const key = identityKey(value);
        const filterKey = /^[a-z]:\//i.test(key) || key.startsWith("//") ? identityKey(filter).toLowerCase() : identityKey(filter);
        return key === filterKey || identityBasename(value) === filterKey;
      });
      let filterBasis = aliases.length ? "metadata" : "unfiltered_unknown_identity";
      if (args.repository_filter && (!family || !matches(args.repository_filter, [family]))) { filteredOut++; continue; }
      if (args.project_filter) {
        if (aliases.length) {
          if (!matches(args.project_filter, aliases)) { filteredOut++; continue; }
        } else {
          if (!path.basename(file).includes(args.project_filter)) { filteredOut++; continue; }
          filterBasis = "legacy_filename_fallback";
        }
      }
      if (filterBasis === "legacy_filename_fallback") legacyMatches++;
      else if (aliases.length) metadataMatches++;
      const tools = new Map<string, ToolObservation>();
      let previous: { tool: string; arguments: string | null; failed: boolean } | null = null;
      let streak = 0;
      let replayEntries = 0;
      let calls = 0;
      let failedCalls = 0;
      await this.readAnalyticsStream(file, window, source, "replay", entry => {
        if (!entry) { previous = null; streak = 0; return; }
        replayEntries++;
        const tool = typeof entry.tool === "string" && entry.tool ? entry.tool : null;
        if (!tool) { previous = null; streak = 0; return; }
        calls++;
        const observation = tools.get(tool) ?? emptyToolObservation();
        observation.total++;
        const argumentsKey = completeArguments(entry);
        const failed = explicitFailure(entry);
        if (failed) failedCalls++;
        if (previous?.tool === tool) {
          observation.adjacency_total++;
          streak++;
          if (previous.failed && argumentsKey !== null && previous.arguments === argumentsKey) {
            observation.retry_after_failure_count++;
            if (failed) observation.failed_retry_count++;
          }
        } else streak = 1;
        observation.longest_streak = Math.max(observation.longest_streak, streak);
        tools.set(tool, observation);
        previous = { tool, arguments: argumentsKey, failed };
      }, roots);
      // Always read companions for matched files, even with no timed replay: a denial must not become "no evidence".
      let evidenceEntries = 0;
      let accepted = 0;
      const evidenceFound = await this.readAnalyticsStream(file.replace(/-replay\.jsonl$/, "-evidence.jsonl"), window, source, "evidence", entry => {
        if (!entry) return;
        evidenceEntries++;
        if (entry.accepted === true && ["acceptance", "deliverable", "report"].includes(entry.type)) accepted++;
      }, roots);
      if (replayEntries === 0) continue;
      sessions.push({
        session_id: path.basename(file).replace(/-replay\.jsonl$/, ""), source: source.source,
        repository_family: family, identity_basis: family ? `recorded_canonical_root:${metadata.fieldSources?.canonicalRepoRoot ?? metadata.source}` : "unknown_canonical_repository",
        filter_basis: filterBasis, purpose: metadata.purpose ?? null, metadata_sources: metadata.fieldSources,
        replay_entries: replayEntries, evidence_entries: evidenceEntries,
        evidence_status: evidenceFound ? "observed" : "missing", accepted_deliverables: accepted,
        tools, tool_calls: calls, failed_calls: failedCalls,
      });
    }
    return {
      sessions,
      coverage: {
        status: sessions.length ? "partial" : "unknown",
        sources: sources.map(source => ({
          ...source,
          replay_lag_to_end_ms: source.replay.last_event_time === null ? null : Math.max(0, window.end - Date.parse(source.replay.last_event_time)),
          evidence_lag_to_end_ms: source.evidence.last_event_time === null ? null : Math.max(0, window.end - Date.parse(source.evidence.last_event_time)),
        })),
        metadata_matches: metadataMatches,
        legacy_filename_matches: legacyMatches,
        sessions_filtered_out: filteredOut,
        source_scope: roots === undefined ? "Configured EVOKORE primary and extra session roots" : "Owner storage only; shared, extra, workspace and Claude roots excluded",
        profile_coverage: "unverified; a listed root does not establish active client/profile instrumentation",
        analyzer_profile: { context_window_tokens: this.profile.contextWindowTokens, usage_field_shape: this.profile.usageFieldShape },
        analyzer_build: getBuildProvenance(),
        analyzer_build_basis: "process_captured_artifact",
        recorded_builds_basis: "unverified_session_metadata",
        cost_usd: null,
        limitations: [
          "Watermarks describe retained observed event times, not completeness or live freshness guarantees.",
          "Metadata is recorded session identity, not a fresh Git attestation; legacy snapshots are not historical as-of evidence.",
          "Analyzer build comes from the process-captured build artifact (unknown when missing or invalid). Recorded client builds are unverified session metadata and do not establish client adoption.",
          "Replay summaries are truncated; retries without complete arguments remain unknown.",
          "Request transcripts, stats caches, quota snapshots and cumulative model counters are not ingested or summed.",
          "Missing, malformed or untimed telemetry cannot establish absence of activity or acceptance. Short sessions with recorded tool failures bypass min_tool_calls; missing failure telemetry remains unknown.",
        ],
      },
    };
  }

  // ---- Shared helpers ----

  private async listSessionFiles(
    kind: "replay" | "evidence",
    _projectFilter: string | undefined,
    _daysBack: number,
    roots?: string[],
    sources?: SourceCoverage[],
  ): Promise<string[]> {
    const suffix = kind === "replay" ? "-replay.jsonl" : "-evidence.jsonl";
    const selected: string[] = [];
    const seen = new Set<string>();
    for (const dir of roots ?? resolveAllSessionsDirs()) {
      const entries = await readDirectoryOrAbsent(dir, roots === undefined);
      const source: SourceCoverage = {
        source: roots === undefined ? dir : "owner-storage", status: entries === null ? "absent" : "observed",
        candidate_replay_files: 0, file_exclusions: {}, replay: emptyStreamCoverage(), evidence: emptyStreamCoverage(), metadata: emptyStreamCoverage(),
        recorded_profiles: [], recorded_builds: [],
      };
      // Alias roots must not count the same files twice. Reads still authorize each descriptor independently.
      let key: string;
      try { key = pathKey(entries === null ? path.resolve(dir) : await fs.realpath(dir)); }
      catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code;
        if (code === "ENOENT" && isLegitimatelyMissingStateFile(dir)) continue;
        throw new SessionDirectoryError(roots === undefined ? `Cannot list session directory ${dir}: ${code ?? "unknown error"}` : "Owner session storage is unavailable", code, { cause: error });
      }
      if (seen.has(key)) continue;
      seen.add(key);
      sources?.push(source);
      if (entries === null) continue;
      for (const name of entries.sort()) {
        if (!name.endsWith(suffix)) continue;
        source.candidate_replay_files++;
        const full = path.join(dir, name);
        try {
          const stat = await statConfinedFile(full, roots);
          if (!stat.isFile() || stat.size > MAX_CONFINED_FILE_BYTES) {
            const reason = stat.isFile() ? "TOO_LARGE" : "NOT_REGULAR";
            source.file_exclusions[reason] = (source.file_exclusions[reason] ?? 0) + 1;
            continue;
          }
          // File mtimes and session creation times are deliberately not selection criteria.
          selected.push(full);
        } catch (error) {
          skipListedFile(error, full, roots, "session listing");
          skipVanishedOrThrow(error, full, roots === undefined);
          const reason = error instanceof ConfinedReadError ? error.code : "VANISHED";
          source.file_exclusions[reason] = (source.file_exclusions[reason] ?? 0) + 1;
        }
      }
    }
    return selected;
  }
}

/**
 * What one candidate's failure means for a directory scan (the caller then moves to the next file). A plain miss or a
 * non-session object is skipped quietly, a multi-linked or sensitive file with a warning; anything that leaves the
 * file's state unknown (UNAVAILABLE: locked, EPERM, EACCES; UNVERIFIED; ROOT_REDIRECTED) is thrown in BOTH modes so
 * the tools report an error rather than zero sessions. UNAVAILABLE is rethrown as a SessionDirectoryError carrying the
 * errno (path-free for owner roots); the other codes surface as the ConfinedReadError itself. Explicit-roots (HTTP) mode throws every code but HARDLINK.
 */
function skipListedFile(error: unknown, full: string, roots: string[] | undefined, what: string): void {
  if (!(error instanceof ConfinedReadError)) return;
  if (error.code === "HARDLINK" || (roots === undefined && error.code === "SENSITIVE")) { console.error(`[EVOKORE] ${what} skipped a ${error.code === "HARDLINK" ? "multi-linked" : "sensitive"} file: ${full}`); return; }
  if (roots === undefined && ["OUTSIDE", "ENOENT_IN_ROOT", "NOT_REGULAR", "TOO_LARGE"].includes(error.code)) return;
  if (error.code === "UNAVAILABLE") {
    // A member that exists but cannot be opened is an unavailable store, reported like an unlistable directory. The raw
    // ConfinedReadError names the path and drops the errno, so rebuild it: the operator path carries the errno and the
    // underlying detail, the owner-confined path stays generic (it must never reveal storage paths).
    // The detail is the confined reader's own message ("Cannot access file: <path>") so the operator text keeps naming
    // the policy-level failure; the raw fs error stays on `cause`.
    throw new SessionDirectoryError(
      roots === undefined ? `Cannot read session file ${full}: ${error.errnoCode ?? "unknown error"}: ${error.message}` : "Owner session storage is unavailable",
      error.errnoCode,
      { cause: error },
    );
  }
  throw error;
}

function toNum(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function parseEventTime(value: unknown): { ms: number; encoding: "unix_ms" | "iso8601" } | null {
  if (typeof value === "number" && Number.isFinite(value) && Number.isFinite(new Date(value).getTime())) {
    return { ms: value, encoding: "unix_ms" };
  }
  // Reject locale dates, numeric strings and timezone-naive timestamps instead of applying host timezone rules.
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return null;
  const ms = Date.parse(value);
  const date = Date.parse(`${value.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== value.slice(0, 10)) return null;
  return Number.isFinite(ms) ? { ms, encoding: "iso8601" } : null;
}

function emptyStreamCoverage(): StreamCoverage {
  return {
    files_read: 0, files_missing: 0, nonempty_lines: 0, parsed_entries: 0,
    parse_exclusions: 0, shape_exclusions: 0, untimed_exclusions: 0,
    before_start: 0, at_or_after_end: 0, selected_entries: 0, timestamp_encodings: {},
    first_event_time: null, last_event_time: null, first_selected_time: null, last_selected_time: null,
  };
}

function recordWatermark(coverage: StreamCoverage, ms: number, selected: boolean): void {
  const first = selected ? "first_selected_time" : "first_event_time";
  const last = selected ? "last_selected_time" : "last_event_time";
  const iso = new Date(ms).toISOString();
  if (coverage[first] === null || ms < Date.parse(coverage[first]!)) coverage[first] = iso;
  if (coverage[last] === null || ms > Date.parse(coverage[last]!)) coverage[last] = iso;
}

function recordProvenance(source: SourceCoverage, entry: Record<string, any>): void {
  for (const [value, target] of [
    [entry.profile ?? entry.profile_id, source.recorded_profiles],
    [entry.build_commit ?? entry.build?.commit, source.recorded_builds],
  ] as const) {
    if (typeof value === "string" && value && !target.includes(value)) target.push(value);
  }
}

/** Host-independent normalization of recorded paths; do not probe repository paths outside session confinement. */
function identityKey(value: string): string {
  const normalized = value.trim().replace(/\\/g, "/").replace(/\/$/, "");
  return /^[a-z]:\//i.test(normalized) || normalized.startsWith("//") ? path.win32.normalize(normalized).replace(/\\/g, "/").toLowerCase() : path.posix.normalize(normalized);
}

function identityBasename(value: string): string {
  return path.posix.basename(identityKey(value));
}

function emptyToolObservation(): ToolObservation {
  return { total: 0, adjacency_total: 0, longest_streak: 0, retry_after_failure_count: 0, failed_retry_count: 0 };
}

function completeArguments(entry: Record<string, any>): string | null {
  if ([entry.args_truncated, entry.arguments_truncated, entry.tool_input_truncated, entry.input_truncated].includes(true)) return null;
  const value = entry.tool_input ?? entry.args ?? entry.arguments ?? entry.input;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const stable = (v: any, depth: number): string => {
    if (depth > 64) throw new Error("Argument nesting exceeds comparison bound");
    if (Array.isArray(v)) return `[${v.map(item => stable(item, depth + 1)).join(",")}]`;
    if (v && typeof v === "object") return `{${Object.keys(v).sort().map(key => `${JSON.stringify(key)}:${stable(v[key], depth + 1)}`).join(",")}}`;
    return JSON.stringify(v) ?? "null";
  };
  try { return stable(value, 0); } catch { return null; }
}

function explicitFailure(entry: Record<string, any>): boolean {
  return entry.outcome === "error" || entry.outcome === "failed" || entry.is_error === true || entry.isError === true ||
    entry.passed === false || entry.success === false || entry.result?.isError === true ||
    (typeof entry.exit_code === "number" && entry.exit_code !== 0);
}
