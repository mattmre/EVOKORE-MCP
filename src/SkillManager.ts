// @AI:NAV[SEC:imports] Import declarations
import fs from "fs/promises";
import fsSync from "fs";
import path from "path";
import crypto from "crypto";
import yaml from "yaml";
import { httpGet } from "./httpUtils";
import Fuse from "fuse.js";
import { Tool, Resource, ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { ProxyManager } from "./ProxyManager";
import { RegistryManager, RegistryEntry, RegistryIndex } from "./RegistryManager";
import { TelemetryIndex } from "./TelemetryIndex";
import { resolveEvokoreHome } from "./evokoreHome";
import { mkdirPrivate, sharedWritableReasonAsync } from "./privateStorage";
import { getBuildProvenance } from "./BuildProvenance";
import { startSkillWatcher, type SkillWatcher } from "./skillWatcher";
import { rerank as rerankCandidates } from "./rerank/successRerank";
import {
// @AI:NAV[END:imports]
  assertSandboxEnv,
  createSandbox,
  normalizeSandboxLanguage,
  type SandboxLanguage,
  type SandboxOptions,
  type SandboxResult,
} from "./ContainerSandbox";

// Shared offline controls also serve CLI adapters. Model roles here are
// independent of SkillExecutionContext.role, which remains an RBAC identity.
const { getRoleStatus, resolveControl, planDecision } = require("../scripts/routing/policy");

// P1-7 (SL-11): allow an EVOKORE_SKILLS_DIR override so deployments can point
// at a curated, host-specific skills tree without editing code. Resolved at
// call time so tests (and late env injection) do not need a process restart.
function resolveSkillsDir(): string {
  return process.env.EVOKORE_SKILLS_DIR
    ? path.resolve(process.env.EVOKORE_SKILLS_DIR)
    : path.resolve(__dirname, "../SKILLS");
}
// Approval semantics change when fence parsing changes. Old approvals must
// not authorize a different block at the same step after an upgrade.
export const SKILL_CODE_PARSER_VERSION = "indented-fences-v1";
const REMOTE_QUARANTINE_CATEGORY = "Remote Quarantine";
function remoteQuarantineDirectory(): string {
  return path.join(resolveEvokoreHome(), "remote-skills", REMOTE_QUARANTINE_CATEGORY);
}

const DEFAULT_CONFIG_FILE = path.resolve(__dirname, "../mcp.config.json");
const DEFAULT_SKILL_GRAPH_FILE = path.resolve(__dirname, "../skill-graph.json");
const SKIP_DIRS = new Set([
  "node_modules", ".git", "__pycache__", "__tests__",
  ".claude", "themes", "assets", "scripts",
  // P1-7 (SL-02): the vendored AWESOME CLAUDE CODE RESOURCES prompt pack is
  // not a skills library — 50+ foreign CLAUDE.md prompts were being indexed
  // under auto-stamped generic frontmatter and polluting search.
  "AWESOME CLAUDE CODE RESOURCES",
  // Vendored upstream submodules. Adapter SKILL.md files live in EVOKORE
  // category dirs and reference the submodule via `upstream:` /
  // `upstream-sha:` / `upstream-path:` frontmatter; the raw submodule
  // contents themselves are NOT indexed.
  "upstream"
]);

// Strict SKILL.md-only indexing (v3.2.0): only exact `SKILL.md` directory
// entries are indexed as skills. Loose Markdown files (reference leaves,
// panel-of-experts sub-docs, examples, templates, and lowercase `skill.md`
// on case-insensitive filesystems) are never indexed.
const EXACT_SKILL_FILENAME = "SKILL.md";

const PLACEHOLDER_SKILL_NAMES = new Set([
  "kebab-case-name",
  "skill-name",
  "your-skill-name",
  "my-skill-name",
  "example-skill",
  "sample-skill",
  "template-skill",
  "placeholder",
  "placeholder-skill",
  "todo",
  "tbd",
  "changeme",
  "replace-me",
  "saas-market-sizing-example"
]);

/**
 * Returns true when a declared or fallback skill name is an unexpanded
 * template placeholder (e.g., `<kebab-case-name>`, `kebab-case-name`,
 * `{{skill_name}}`, `${name}`, `saas-market-sizing-example`).
 */
export function isPlaceholderSkillName(name: string): boolean {
  const trimmed = String(name ?? "").trim();
  if (!trimmed) return true;
  if (/<[^>]+>/.test(trimmed)) return true;
  if (/\{\{[^}]+\}\}/.test(trimmed)) return true;
  if (/\$\{[^}]+\}/.test(trimmed)) return true;
  if (/^\[[^\]]+\]$/.test(trimmed)) return true;

  const normalized = trimmed.toLowerCase().replace(/[_\s]+/g, "-");
  if (PLACEHOLDER_SKILL_NAMES.has(normalized)) return true;
  if (normalized.startsWith("saas-market-sizing-example-")) return true;
  return false;
}

const MAX_DEPTH = 5;
// Deepest directory level (SKILLS root = 0) the indexer reads a SKILL.md from:
// categories are level 1 (walked at depth 0), walkDirectory reads exact `SKILL.md`
// inside the current directory up to depth MAX_DEPTH + 1 (level MAX_DEPTH + 2).
// The per-directory watcher must reach that exact level so Linux refreshes match win32/darwin.
export const WATCH_MAX_LEVEL = MAX_DEPTH + 2;

// SL-03/SL-04 (2026-08-10): cap injected skill bodies to a fixed preview so
// resolve_workflow / get_skill_help never blow the model context window.
// The 2000-char default matches the pre-existing resolveWorkflowText (PROMPT
// variant) behavior; EVOKORE_SKILL_BODY_PREVIEW_CHARS tunes it for smaller
// windows (e.g. flash-tier hosts).
const skillBodyPreviewEnv = Number(process.env.EVOKORE_SKILL_BODY_PREVIEW_CHARS);
const SKILL_BODY_PREVIEW_CHARS =
  Number.isFinite(skillBodyPreviewEnv) && skillBodyPreviewEnv > 0
    ? Math.floor(skillBodyPreviewEnv)
    : 2000;

// Four call sites (resolve_workflow TOOL + PROMPT, get_skill_help TOOL +
// PROMPT) MUST cap identically — truncatedSkillBody keeps them aligned.
// previewSkillBody stays the raw slice so the 2000-char seam stays stable.
export function previewSkillBody(content: string | undefined | null): string {
  return String(content ?? "").slice(0, SKILL_BODY_PREVIEW_CHARS);
}

export function skillResourceUri(skill: {
  category: string;
  subcategory?: string;
  name: string;
}): string {
  const subcatSegment = skill.subcategory
    ? "/" + skill.subcategory.replace(/[^a-zA-Z0-9-/]/g, "-")
    : "";
  return (
    "skill://" +
    skill.category.replace(/[^a-zA-Z0-9-]/g, "-") +
    subcatSegment +
    "/" +
    skill.name.replace(/[^a-zA-Z0-9-]/g, "-")
  );
}

function skillBodyOffset(offset: number | undefined): number {
  if (typeof offset !== "number" || !Number.isFinite(offset) || offset <= 0) return 0;
  return Math.floor(offset);
}

/**
 * Slice a skill body from offset and, when more remains, append the
 * continuation marker. N is the first character not included.
 */
export function truncatedSkillBody(
  content: string | undefined | null,
  uri: string,
  offset?: number,
): string {
  const text = String(content ?? "");
  const start = skillBodyOffset(offset);
  const slice = text.slice(start, start + SKILL_BODY_PREVIEW_CHARS);
  const end = start + slice.length;
  if (end >= text.length) return slice;
  return (
    slice +
    "\n\n[truncated " + end + " of " + text.length +
    " chars; read " + uri + " or pass offset]"
  );
}

function descriptionFromSkillBytes(bytes: string): string {
  const match = bytes.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return "No description provided.";
  try {
    const frontmatter = yaml.parse(match[1]);
    const description = frontmatter && typeof frontmatter === "object" && "description" in frontmatter
      ? frontmatter.description
      : undefined;
    return typeof description === "string" && description.trim() ? description : "No description provided.";
  } catch {
    return "No description provided.";
  }
}

// @AI:NAV[SEC:interface-skillexecutioncontext] interface SkillExecutionContext
export interface SkillExecutionContext {
  sessionId: string;
  role: string | null;
  metadata: Map<string, unknown>;
  /** Set only by server dispatch after consuming an exact-content approval. */
  approvedSkillSha256?: string;
  /** Trusted HTTP actor/session binding for native-delegated proxy calls. */
  proxyApprovalScope?: string;
}
// @AI:NAV[END:interface-skillexecutioncontext]

// @AI:NAV[SEC:interface-skilldependency] interface SkillDependency
export interface SkillDependency {
  name: string;
  minVersion?: string;
}
// @AI:NAV[END:interface-skilldependency]

// @AI:NAV[SEC:interface-skillmetadata] interface SkillMetadata
/** Host fitness for SL-05 self-host inventory truth. */
export type SkillHostFitness = "portable" | "self-host" | "claude-only";

export interface SkillMetadata {
  name: string;
  description: string;
  category: string;
  subcategory: string;
  declaredCategory: string;
  tags: string[];
  aliases: string[];
  resolutionHints: string[];
  metadata: Record<string, any>;
  metadataText: string;
  searchableText: string;
  pathDepth: number;
  filePath: string;
  content: string;
  version?: string;
  requires?: SkillDependency[];
  conflicts?: string[];
  /** SL-05: default portable; claude-only filtered when EVOKORE_SKILL_HOST_MODE=self-host */
  hostFitness: SkillHostFitness;
}

/** Known Claude-coupled skill names (migration SL-05). Tag without deleting. */
export const CLAUDE_COUPLED_SKILL_NAMES = new Set([
  "artifacts-builder",
  "brand-guidelines",
  "developer-growth-analysis",
  "hooks-automation",
  "internal-comms",
  "theme-factory",
]);

/** Normalize skill query for SL-05 alias match (hyphen / underscore / collapsed). */
export function normalizeSkillQueryKey(name: string): string {
  return String(name || "")
    .toLowerCase()
    .trim()
    .replace(/_/g, "-")
    .replace(/\s+/g, "-");
}

/**
 * True when the query is a known claude-only skill name or a trivial alias
 * (underscores, missing hyphen). Used to refuse Fuse remaps under self-host.
 */
export function isClaudeOnlyQueryName(name: string): boolean {
  const key = normalizeSkillQueryKey(name);
  if (!key) return false;
  if (CLAUDE_COUPLED_SKILL_NAMES.has(key)) return true;
  const collapsed = key.replace(/-/g, "");
  for (const n of CLAUDE_COUPLED_SKILL_NAMES) {
    if (n.replace(/-/g, "") === collapsed) return true;
  }
  return false;
}

/**
 * When EVOKORE_SKILL_HOST_MODE=self-host (or deepseek-local profile without
 * override), claude-only skills are omitted from search/list/index stats.
 */
/** Categories hidden in EVOKORE_SKILL_HOST_MODE=core (reference packs). */
export const CORE_HIDDEN_CATEGORIES: Record<string, true> = {
  "WSHOBSON PLUGINS": true,
  "Stitch Skills": true,
  "HIVE FRAMEWORK": true,
};

export type SkillHostMode = "all" | "self-host" | "core";

export function skillHostMode(env: NodeJS.ProcessEnv = process.env): SkillHostMode {
  const raw = String(env.EVOKORE_SKILL_HOST_MODE || "").toLowerCase().trim();
  if (raw === "core" || raw === "operator") return "core";
  if (raw === "self-host" || raw === "selfhost") return "self-host";
  if (raw === "all" || raw === "full") return "all";
  // Product default: core (operator OS). Explicit `all` restores the catalog.
  // deepseek-local without override still at least hides claude-only via core.
  const profile = String(env.EVOKORE_MODEL_PROFILE || "").toLowerCase().replace(/_/g, "-");
  if (profile === "deepseek-local" || profile === "deepseek" || profile === "local") {
    return "core";
  }
  return "core";
}

export function isCoreHiddenCategory(category: string): boolean {
  return CORE_HIDDEN_CATEGORIES[String(category || "").trim()] === true;
}

export function resolveHostFitness(
  name: string,
  frontmatter: Record<string, unknown> | null | undefined
): SkillHostFitness {
  const raw = String(
    (frontmatter && (frontmatter["host-fitness"] || frontmatter["hostFitness"])) || ""
  )
    .toLowerCase()
    .trim();
  if (raw === "claude-only" || raw === "claude" || raw === "anthropic") return "claude-only";
  if (raw === "self-host" || raw === "selfhost" || raw === "local") return "self-host";
  if (raw === "portable" || raw === "any") return "portable";
  if (CLAUDE_COUPLED_SKILL_NAMES.has(name)) return "claude-only";
  return "portable";
}
// @AI:NAV[END:interface-skillmetadata]

// @AI:NAV[SEC:interface-skillindexstats] interface SkillIndexStats
export interface SkillIndexStats {
  totalSkills: number;
  categories: string[];
  loadTimeMs: number;
  fuseIndexSizeKb: number;
  lastSearchMs: number;
}
// @AI:NAV[END:interface-skillindexstats]

// @AI:NAV[SEC:interface-skillrefreshresult] interface SkillRefreshResult
export interface SkillRefreshResult {
  added: number;
  removed: number;
  updated: number;
  total: number;
  refreshTimeMs: number;
}
// @AI:NAV[END:interface-skillrefreshresult]

// @AI:NAV[SEC:interface-skillregistry] interface SkillRegistry
export interface SkillRegistry {
  name: string;
  baseUrl: string;
  index: string;
}
// @AI:NAV[END:interface-skillregistry]

// @AI:NAV[SEC:interface-skillgraph] interface SkillCompositionGraph
export interface SkillCompositionEdge {
  from: string;
  to: string;
  file: string;
  line: number;
  kind: "direct" | "transitive";
  /**
   * Wave 0d-f — chars/4 token-cost estimate of the *source* SKILL.md
   * body, capped at 50000. The runtime uses this to apply soft budget
   * gating before auto-activating downstream tools.
   */
  tokenCostEstimate?: number;
}

export interface SkillCompositionRejectedCycle {
  from: string;
  to: string;
  file: string;
  line: number;
  reason: string;
}

export interface SkillCompositionGraph {
  generatedAt: string;
  sourceCount: number;
  edges: SkillCompositionEdge[];
  cycles: Array<{ path: string[] }>;
  warnings: string[];
  mandatoryInjectionPoints?: string[];
  transitiveCloseExpand?: string[];
  maxDepth?: number;
  /**
   * Wave 0d-f — edges dropped during graph build because accepting them
   * would close a cycle. Empty on a healthy graph.
   */
  _rejected_cycles?: SkillCompositionRejectedCycle[];
}

export interface SkillNextStep {
  skill: string;
  reason?: string;
  /** Only kind "direct" is loaded into the tool result. Omitted kind is not direct. */
  kind?: "direct" | "transitive";
  /** Wave 0d-f — token-cost estimate carried through from the edge. */
  tokenCostEstimate?: number;
  /** Delivery or deferral marker. Skill-only names use skill_instructions, not a silent skip. */
  hint?: string;
}
// @AI:NAV[END:interface-skillgraph]

// @AI:NAV[SEC:interface-registryskillentry] interface RegistrySkillEntry
export interface RegistrySkillEntry {
  name: string;
  description: string;
  url: string;
  category?: string;
  version?: string;
  author?: string;
  tags?: string[];
  checksum?: string;
}
// @AI:NAV[END:interface-registryskillentry]

// @AI:NAV[SEC:interface-fetchskillresult] interface FetchSkillResult
export interface FetchSkillResult {
  name: string;
  path: string;
  isNew: boolean;
  checksumVerified?: boolean;
}
// @AI:NAV[END:interface-fetchskillresult]

// @AI:NAV[SEC:interface-skillsearchmatch] interface SkillSearchMatch
export interface SkillSearchMatch {
  skill: SkillMetadata;
  score: number;
  reasons: string[];
}
// @AI:NAV[END:interface-skillsearchmatch]

const SEARCH_STOP_WORDS = new Set([
  "a", "an", "and", "as", "at", "by", "for", "from", "i", "in", "into", "it",
  "me", "my", "new", "of", "on", "or", "please", "the", "to", "up", "we", "with"
]);

// @AI:NAV[SEC:class-skillmanager] class SkillManager
export class SkillManager {
  private skillsCache: Map<string, SkillMetadata> = new Map();
  private fuseIndex: Fuse<SkillMetadata> | null = null;
  private proxyManager: ProxyManager;
  private registryManager: RegistryManager;
  private _loadTimeMs: number = 0;
  private _lastSearchMs: number = 0;
  private _fuseIndexSizeKb: number = 0;
  private watcher: SkillWatcher | null = null;
  private onRefreshCallback: (() => void) | null = null;
  private telemetryIndex: TelemetryIndex;
  /**
   * Sprint 3.x — schema-deferred tools/list support. The describe_tool
   * native needs a way to look up the *full* (non-deferred) schema for
   * any tool by name, including proxied tools. index.ts wires this
   * resolver during setup so SkillManager can answer describe_tool calls
   * without owning the unified catalog directly.
   */
  private toolSchemaResolver: ((name: string) => Tool | undefined) | null = null;

  /**
   * Cached skill composition graph (generated by
   * `scripts/derive-skill-composition.js`). Lazy-loaded on first
   * `execute_skill` call. Stale-checked via mtime so a rebuild on
   * disk is picked up without restarting the server. The cache is
   * also invalidated explicitly by `refreshSkills()`.
   */
  private skillGraphCache: SkillCompositionGraph | null = null;
  private skillGraphCacheMtimeMs: number = 0;
  private skillGraphMissingWarned: boolean = false;

  /** Allowlist of environment variable keys safe to pass to sandbox subprocesses. */
  private static readonly SAFE_ENV_KEYS = new Set([
    'PATH', 'HOME', 'USER', 'SHELL', 'LANG', 'TERM', 'TMPDIR', 'TMP', 'TEMP',
    'SYSTEMROOT', 'COMSPEC', 'WINDIR', 'PROGRAMFILES', 'APPDATA', 'LOCALAPPDATA',
    'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS',
    'NODE_ENV', 'EVOKORE_SANDBOX', 'EVOKORE_SESSION_ROLE', 'EVOKORE_SESSION_ID'
  ]);

  constructor(proxyManager: ProxyManager, registryManager?: RegistryManager, telemetryIndex?: TelemetryIndex) {
    this.proxyManager = proxyManager;
    this.registryManager = registryManager || new RegistryManager();
    this.telemetryIndex = telemetryIndex || new TelemetryIndex();
  }

  /**
   * Sprint 3.x — wired by EvokoreMCPServer during setup so describe_tool
   * can resolve full schemas (including proxied tools) without owning the
   * tool catalog. The resolver receives a tool name and returns the Tool
   * object with its full inputSchema, or undefined if unknown.
   */
  setToolSchemaResolver(resolver: (name: string) => Tool | undefined): void {
    this.toolSchemaResolver = resolver;
  }

  /** Expose the routing telemetry sink (primarily for tests and diagnostics). */
  getTelemetryIndex(): TelemetryIndex {
    return this.telemetryIndex;
  }

  /**
   * Skills visible under the active host mode (SL-05). Full cache remains
   * for explicit fetch by name; search/list/stats use this filter.
   */
  private *visibleSkills(): IterableIterator<SkillMetadata> {
    const mode = skillHostMode();
    for (const skill of this.skillsCache.values()) {
      if (mode === "self-host" && skill.hostFitness === "claude-only") continue;
      if (mode === "core") {
        if (skill.hostFitness === "claude-only") continue;
        if (isCoreHiddenCategory(skill.category)) continue;
      }
      yield skill;
    }
  }

  getStats(): SkillIndexStats {
    const categories = new Set<string>();
    let total = 0;
    for (const skill of this.visibleSkills()) {
      categories.add(skill.category);
      total++;
    }

    return {
      totalSkills: total,
      categories: Array.from(categories).sort(),
      loadTimeMs: this._loadTimeMs,
      fuseIndexSizeKb: this._fuseIndexSizeKb,
      lastSearchMs: this._lastSearchMs
    };
  }

  async loadSkills(failClosed = false) {
    const loadStart = Date.now();
    try {
      const newCache = new Map<string, SkillMetadata>();

      const scanStart = Date.now();
      const categories = await fs.readdir(resolveSkillsDir()).catch(error => { if (failClosed) throw error; return []; });

      // Parallelize lstat calls for top-level categories
      const categoryStats = await Promise.all(
        categories.map(async (category) => {
          const categoryPath = path.join(resolveSkillsDir(), category);
          const stat = await fs.lstat(categoryPath).catch(error => { if (failClosed) throw error; return null; });
          return { category, categoryPath, stat };
        })
      );

      // Parallelize walkDirectory calls for all valid categories.
      // Top-level categories matching SKIP_DIRS (e.g., `upstream`, which holds
      // read-only vendored submodules) are excluded so their raw contents
      // never enter the index — adapter SKILL.md files for vendored upstreams
      // live in EVOKORE category dirs and are indexed normally.
      await Promise.all(
        categoryStats
          .filter(({ stat, category }) =>
            stat && !stat.isSymbolicLink() && stat.isDirectory() && !SKIP_DIRS.has(category)
          )
          .map(({ categoryPath, category }) =>
            this.walkDirectory(categoryPath, category, "", 0, newCache, failClosed)
          )
      );
      // Remote content lives outside the operator's source/skill checkout.
      // Missing storage is empty; unreadable or linked storage fails closed.
      const quarantine = remoteQuarantineDirectory();
      let quarantineStat: fsSync.Stats | null = null;
      try { quarantineStat = await fs.lstat(quarantine); }
      catch (error: any) { if (error.code !== "ENOENT") throw error; }
      if (quarantineStat) {
        // On win32 each check is an icacls round trip (~0.2 s): it is awaited (sharedWritableReasonAsync, execFile), never execFileSync,
        // because this is an async load that must not stall the event loop, and each distinct path is verified once per load.
        const verified = new Map<string, string | null>();
        const unsafe = async (p: string): Promise<boolean> => { if (!verified.has(p)) verified.set(p, await sharedWritableReasonAsync(p)); return verified.get(p) !== null; };
        for (const parent of new Set([resolveEvokoreHome(), path.dirname(quarantine)])) {
          const stat = await fs.lstat(parent);
          // POSIX: no group/other write and our uid; win32: no Allow-write ACE for a principal other than us/SYSTEM/Administrators.
          if (!stat.isDirectory() || stat.isSymbolicLink() || await unsafe(parent)) {
            throw new Error("Unsafe quarantine storage: use private operator-owned directories.");
          }
        }
        if (quarantineStat.isSymbolicLink() || !quarantineStat.isDirectory() || await unsafe(quarantine)) {
          throw new Error("Unsafe quarantine directory: use a private operator-owned directory without symbolic links.");
        }
        await this.walkDirectory(quarantine, REMOTE_QUARANTINE_CATEGORY, "", 0, newCache, true);
      }
      const dirScanMs = Date.now() - scanStart;

      const duplicateNames = new Map<string, SkillMetadata[]>();
      for (const skill of newCache.values()) {
        const key = skill.name.toLowerCase();
        const matches = duplicateNames.get(key) ?? [];
        matches.push(skill);
        duplicateNames.set(key, matches);
      }
      for (const [name, matches] of duplicateNames) {
        if (matches.length < 2) continue;
        matches.sort((left, right) => this.compareSkillPrecedence(left, right));
        console.error(`[EVOKORE] Duplicate skill name '${name}': preferring ${matches[0].filePath}`);
      }

      const fuseStart = Date.now();
      const newFuseIndex = new Fuse(Array.from(newCache.values()), {
        keys: [
          { name: "name", weight: 0.22 },
          { name: "description", weight: 0.18 },
          { name: "category", weight: 0.05 },
          { name: "subcategory", weight: 0.05 },
          { name: "declaredCategory", weight: 0.04 },
          { name: "tags", weight: 0.08 },
          { name: "aliases", weight: 0.12 },
          { name: "resolutionHints", weight: 0.08 },
          { name: "metadataText", weight: 0.06 },
          { name: "searchableText", weight: 0.07 },
          { name: "content", weight: 0.05 }
        ],
        threshold: 0.4,
        ignoreLocation: true,
        includeScore: true
      });
      const fuseMs = Date.now() - fuseStart;

      // Atomic swap: only update instance state after everything succeeds
      this.skillsCache = newCache;
      this.fuseIndex = newFuseIndex;
      this._fuseIndexSizeKb = Math.round((newCache.size * 2) * 100) / 100;

      this._loadTimeMs = Date.now() - loadStart;
      console.error(`[EVOKORE] Skill indexing: ${dirScanMs}ms scan, ${fuseMs}ms index, ${this.getSkillCount()} visible skills (${this.skillsCache.size} raw)`);
    } catch (e) {
      this._loadTimeMs = Date.now() - loadStart;
      console.error("[EVOKORE] Error loading skills directory:", e);
      if (failClosed) throw new Error("Cannot verify existing skill names; remote fetch is refused.");
    }
  }

  async refreshSkills(): Promise<SkillRefreshResult> {
    // SL-05: added/removed/total describe the host-visible effective set, not
    // the raw index. skillsCache holds every canonical SKILL.md; getSkillCount(),
    // search/list/stats all iterate the host-mode filter, so refresh results
    // must use the same filtered view or `total` silently disagrees with the
    // served count under default core host mode.
    const visibleKeys = (): Set<string> => {
      const keys = new Set<string>();
      for (const skill of this.visibleSkills()) {
        keys.add(`${skill.category}/${skill.name}`.toLowerCase());
      }
      return keys;
    };

    const oldKeys = visibleKeys();
    const refreshStart = Date.now();

    // Invalidate the composition-graph cache so a subsequent
    // execute_skill picks up any rebuilt skill-graph.json.
    this._resetSkillGraphCache();

    await this.loadSkills();

    const newKeys = visibleKeys();
    const refreshTimeMs = Date.now() - refreshStart;

    const added = [...newKeys].filter(k => !oldKeys.has(k)).length;
    const removed = [...oldKeys].filter(k => !newKeys.has(k)).length;
    const total = newKeys.size;
    const updated = total - added;

    console.error(`[EVOKORE] Skill refresh: +${added} -${removed} ~${updated} = ${total} total visible (${refreshTimeMs}ms)`);

    return { added, removed, updated, total, refreshTimeMs };
  }

  setOnRefreshCallback(cb: () => void): void {
    this.onRefreshCallback = cb;
  }

  /**
   * Resolve the skill-graph artifact path. Allows operators (and
   * tests) to override via `EVOKORE_SKILL_GRAPH_PATH`.
   */
  private getSkillGraphPath(): string {
    const override = process.env.EVOKORE_SKILL_GRAPH_PATH;
    return override ? path.resolve(override) : DEFAULT_SKILL_GRAPH_FILE;
  }

  /**
   * Lazy-load `skill-graph.json` with mtime-based cache invalidation.
   * Returns null when the file is missing — callers should treat that
   * as an empty graph and emit a single stderr warning per process.
   */
  async loadSkillGraph(): Promise<SkillCompositionGraph | null> {
    const graphPath = this.getSkillGraphPath();
    let stat: fsSync.Stats;
    try {
      // Async stat — cheap, but keeps the event loop free under load.
      stat = await fs.stat(graphPath);
    } catch {
      if (!this.skillGraphMissingWarned) {
        this.skillGraphMissingWarned = true;
        console.error(
          `[EVOKORE] skill-graph.json not found at ${graphPath}; nextSteps[] will be empty. Run 'npm run skill-graph' to generate it.`
        );
      }
      this.skillGraphCache = null;
      this.skillGraphCacheMtimeMs = 0;
      return null;
    }

    if (
      this.skillGraphCache &&
      this.skillGraphCacheMtimeMs === stat.mtimeMs
    ) {
      return this.skillGraphCache;
    }

    try {
      const raw = await fs.readFile(graphPath, "utf-8");
      const parsed = JSON.parse(raw) as SkillCompositionGraph;
      this.skillGraphCache = parsed;
      this.skillGraphCacheMtimeMs = stat.mtimeMs;
      // Reset the missing-warning flag so a subsequent delete triggers it again.
      this.skillGraphMissingWarned = false;
      return parsed;
    } catch (err: any) {
      console.error(
        `[EVOKORE] Failed to parse skill-graph.json: ${err?.message || err}`
      );
      this.skillGraphCache = null;
      this.skillGraphCacheMtimeMs = 0;
      return null;
    }
  }

  /**
   * Test/diagnostic hook to clear the cached skill graph. Production
   * code should rely on the mtime check inside `loadSkillGraph()`.
   */
  _resetSkillGraphCache(): void {
    this.skillGraphCache = null;
    this.skillGraphCacheMtimeMs = 0;
    this.skillGraphMissingWarned = false;
  }

  /**
   * Compute `nextSteps[]` for a given source skill from the cached
   * graph. Returns an empty array when the graph is missing or no
   * edges originate from `sourceSkill`. Transitive edges only appear
   * when the source is in the allowlist (already enforced at graph
   * generation time).
   */
  async computeNextSteps(sourceSkill: string): Promise<SkillNextStep[]> {
    const graph = await this.loadSkillGraph();
    if (!graph || !Array.isArray(graph.edges)) return [];

    const normalized = sourceSkill.toLowerCase();
    const out: SkillNextStep[] = [];
    const seen = new Set<string>();

    for (const edge of graph.edges) {
      if (edge.from.toLowerCase() !== normalized) continue;
      if (seen.has(edge.to)) continue;
      seen.add(edge.to);
      const reason =
        edge.kind === "direct"
          ? `Referenced from ${edge.file}:L${edge.line}`
          : `Transitive from ${edge.from} (depth>=2, allowlisted)`;
      const step: SkillNextStep = { skill: edge.to, reason, kind: edge.kind };
      if (typeof edge.tokenCostEstimate === "number") {
        step.tokenCostEstimate = edge.tokenCostEstimate;
      }
      out.push(step);
    }
    return out;
  }

  enableWatcher(): void {
    if (this.watcher) return;

    if (!fsSync.existsSync(resolveSkillsDir())) {
      console.error("[EVOKORE] Skill watcher: SKILLS directory not found, watcher not started.");
      return;
    }

    // M-06: win32/darwin use one native recursive watch, Linux one watch per indexed directory (src/skillWatcher.ts).
    // An OS watcher error degrades to manual refresh_skills; it never throws out of here or crashes the process.
    this.watcher = startSkillWatcher(resolveSkillsDir(), () => {
      console.error("[EVOKORE] Skill watcher: filesystem change detected, refreshing...");
      this.refreshSkills().then(() => {
        this.onRefreshCallback?.();
      }).catch((err) => {
        console.error("[EVOKORE] Skill watcher: refresh failed:", err);
      });
    }, { skipDirs: SKIP_DIRS, maxDepth: WATCH_MAX_LEVEL });
    if (!this.watcher.degraded) console.error(`[EVOKORE] Skill watcher: watching SKILLS directory for changes (${this.watcher.strategy}).`);
  }

  disableWatcher(): void {
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
      console.error("[EVOKORE] Skill watcher: stopped.");
    }
  }

  private async walkDirectory(
    dirPath: string,
    category: string,
    subcategoryPath: string,
    depth: number,
    targetCache: Map<string, SkillMetadata>,
    failClosed = false,
    currentDirName: string = ""
  ) {
    if (depth > MAX_DEPTH + 1) return;

    // Deterministic duplicate-key policy. Keys are `${category}/${name}`.
    // A collision must resolve to the SHALLOWEST skill (search tiers 1/2
    // sort by pathDepth ascending and rely on "top-level wins over nested
    // duplicate"); same depth ties break lexicographically on filePath.
    // Covered by tests/integration/skill-upsert-collision.test.ts (same name
    // at depth 0 vs nested; same-depth lexico filePath tie).
    const upsertSkill = (cacheKey: string, metadata: SkillMetadata): void => {
      const existing = targetCache.get(cacheKey);
      if (!existing) {
        targetCache.set(cacheKey, metadata);
        return;
      }
      let keeper: SkillMetadata;
      let loser: SkillMetadata;
      if (existing.pathDepth !== metadata.pathDepth) {
        keeper = existing.pathDepth < metadata.pathDepth ? existing : metadata;
      } else {
        keeper = existing.filePath < metadata.filePath ? existing : metadata;
      }
      loser = keeper === existing ? metadata : existing;
      console.error(
        `[EVOKORE] Skill key collision '${cacheKey}': ` +
        `discarding ${loser.filePath} (dup), keeping ${keeper.filePath}`
      );
      targetCache.set(cacheKey, keeper);
    };

    const entries = await fs.readdir(dirPath).catch(error => { if (failClosed) throw error; return []; });

    // Parallelize lstat calls for all entries
    const stats = await Promise.all(
      entries.map((entry) => fs.lstat(path.join(dirPath, entry)).catch(error => { if (failClosed) throw error; return null; }))
    );

    // Strict SKILL.md-only indexing: match only the exact directory entry name
    // `SKILL.md` (prevents loose .md reference/panel/template indexing and
    // prevents lowercase `skill.md` matches on case-insensitive filesystems).
    let canonicalSkillMdPath: string | null = null;
    const subdirs: { entryPath: string; dirName: string }[] = [];

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const entryStat = stats[i];
      if (!entryStat) continue;
      if (entryStat.isSymbolicLink()) continue;

      const entryPath = path.join(dirPath, entry);

      if (!entryStat.isDirectory()) {
        if (entry === EXACT_SKILL_FILENAME && entryStat.isFile()) {
          canonicalSkillMdPath = entryPath;
        }
        continue;
      }

      // Skip excluded directories
      if (SKIP_DIRS.has(entry)) continue;

      if (depth <= MAX_DEPTH) {
        subdirs.push({ entryPath, dirName: entry });
      }
    }

    if (canonicalSkillMdPath) {
      try {
        const content = await fs.readFile(canonicalSkillMdPath, "utf-8");
        const fallbackName = currentDirName || category;
        const metadata = this.parseSkillMarkdown(content, category, canonicalSkillMdPath, fallbackName, subcategoryPath);
        if (metadata) {
          const cacheKey = (category + "/" + metadata.name).toLowerCase();
          upsertSkill(cacheKey, metadata);
        }
      } catch (error) {
        if (failClosed) throw error;
      }
    }

    // Parallelize recursive walkDirectory calls for subdirectories.
    // Preserve exact subcategory and pathDepth semantics:
    // - depth 0 (category dir): children inherit subcategory "" (pathDepth 0)
    // - depth >= 1 (inside currentDirName): children inherit subcategory + "/" + currentDirName
    const nextSubcategory = currentDirName
      ? (subcategoryPath ? subcategoryPath + "/" + currentDirName : currentDirName)
      : subcategoryPath;

    await Promise.all(
      subdirs.map(({ entryPath, dirName }) =>
        this.walkDirectory(entryPath, category, nextSubcategory, depth + 1, targetCache, failClosed, dirName)
      )
    );
  }

  private parseSkillMarkdown(content: string, category: string, filePath: string, fallbackName: string, subcategory: string = ""): SkillMetadata | null {
    const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
    if (!match) return null;

    try {
      const frontmatter = yaml.parse(match[1]);
      if (!frontmatter || typeof frontmatter !== "object" || Array.isArray(frontmatter)) {
        return null;
      }
      if (frontmatter.name !== undefined) {
        if (typeof frontmatter.name !== "string" || !frontmatter.name.trim()) {
          return null;
        }
      }
      const skillName = typeof frontmatter.name === "string"
        ? frontmatter.name.trim()
        : String(fallbackName || "").trim();
      if (isPlaceholderSkillName(skillName)) {
        return null;
      }

      const metadata = this.normalizeMetadata(frontmatter?.metadata);
      const tags = this.collectTags(frontmatter, metadata);
      const aliases = category.toLowerCase() === REMOTE_QUARANTINE_CATEGORY.toLowerCase()
        ? [skillName]
        : this.collectAliases(frontmatter, metadata, fallbackName, subcategory, filePath);
      const resolutionHints = this.collectResolutionHints(frontmatter, content, metadata);

      // Parse optional versioning and dependency fields
      const version = frontmatter?.version || metadata?.version || undefined;
      const requires: SkillDependency[] = Array.isArray(frontmatter?.requires)
        ? frontmatter.requires.map((r: any) => ({
            name: typeof r === "string" ? r : String(r?.name || ""),
            ...(typeof r === "object" && r?.minVersion ? { minVersion: String(r.minVersion) } : {})
          })).filter((r: SkillDependency) => r.name)
        : [];
      const conflicts: string[] = Array.isArray(frontmatter?.conflicts)
        ? frontmatter.conflicts
            .map((c: any) => typeof c === "string" ? c : (c?.name ? String(c.name) : ""))
            .filter(Boolean)
        : [];

      return {
        name: skillName,
        description: frontmatter?.description || "No description provided.",
        category,
        subcategory,
        declaredCategory: frontmatter?.category || category,
        tags,
        aliases,
        resolutionHints,
        metadata,
        metadataText: this.buildMetadataText(metadata, tags),
        hostFitness: resolveHostFitness(skillName, frontmatter),
        searchableText: this.buildSearchableText(
          skillName,
          frontmatter?.description || "No description provided.",
          category,
          subcategory,
          frontmatter?.category || category,
          tags,
          aliases,
          resolutionHints,
          this.buildMetadataText(metadata, tags),
          filePath
        ),
        pathDepth: subcategory ? subcategory.split("/").filter(Boolean).length : 0,
        filePath,
        // Remove empty boundary lines while preserving indentation on the
        // first content line; it can be the opening of an indented fence.
        content: match[2].replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd(),
        ...(version ? { version: String(version) } : {}),
        ...(requires.length > 0 ? { requires } : {}),
        ...(conflicts.length > 0 ? { conflicts } : {})
      };
    } catch (e) {
      return null;
    }
  }

  private normalizeMetadata(value: any): Record<string, any> {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return {};
    }

    return value;
  }

  private collectTags(frontmatter: any, metadata: Record<string, any>): string[] {
    const collected = new Set<string>();

    const addTags = (value: any) => {
      if (Array.isArray(value)) {
        for (const entry of value) {
          if (typeof entry === "string" && entry.trim()) {
            collected.add(entry.trim());
          }
        }
        return;
      }

      if (typeof value === "string" && value.trim()) {
        collected.add(value.trim());
      }
    };

    addTags(frontmatter?.tags);
    addTags(metadata?.tags);

    return Array.from(collected);
  }

  private collectAliases(
    frontmatter: any,
    metadata: Record<string, any>,
    fallbackName: string,
    subcategory: string,
    filePath: string
  ): string[] {
    const collected = new Set<string>();

    const addAlias = (value: any) => {
      if (Array.isArray(value)) {
        for (const entry of value) {
          addAlias(entry);
        }
        return;
      }

      if (typeof value === "string" && value.trim()) {
        collected.add(value.trim());
      }
    };

    addAlias(frontmatter?.alias);
    addAlias(frontmatter?.aliases);
    addAlias(metadata?.alias);
    addAlias(metadata?.aliases);
    addAlias(metadata?.original_command);
    addAlias(fallbackName);

    for (const segment of subcategory.split("/").filter(Boolean)) {
      addAlias(segment);
    }

    const relativePath = path.relative(resolveSkillsDir(), filePath);
    for (const segment of relativePath.split(path.sep)) {
      const cleaned = segment.replace(/\.md$/i, "").trim();
      if (cleaned && cleaned !== "SKILL") {
        addAlias(cleaned);
      }
    }

    return Array.from(collected);
  }

  private collectResolutionHints(frontmatter: any, rawContent: string, metadata: Record<string, any>): string[] {
    const hints = new Set<string>();
    const description = String(frontmatter?.description || "");
    const body = rawContent.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
    const candidates = [
      description,
      String(frontmatter?.summary || ""),
      String(metadata?.summary || ""),
      body.slice(0, 2500)
    ].filter(Boolean);

    const extractMatches = (text: string, regex: RegExp) => {
      const matches = text.matchAll(regex);
      for (const match of matches) {
        const value = match[1]?.trim();
        if (value) {
          hints.add(value.replace(/\s+/g, " "));
        }
      }
    };

    for (const candidate of candidates) {
      extractMatches(candidate, /Use when\s+([^.\n]+)/gi);
      extractMatches(candidate, /This skill should be used when\s+([^.\n]+)/gi);
      extractMatches(candidate, /Perfect for\s+([^.\n]+)/gi);
      extractMatches(candidate, /Triggers:\s*([^.\n]+)/gi);
      extractMatches(candidate, /Use this skill when\s+([^.\n]+)/gi);
    }

    return Array.from(hints);
  }

  private buildMetadataText(metadata: Record<string, any>, tags: string[]): string {
    const fragments: string[] = [];

    const visit = (value: any, keyPath = "") => {
      if (Array.isArray(value)) {
        for (const entry of value) {
          visit(entry, keyPath);
        }
        return;
      }

      if (value && typeof value === "object") {
        for (const [key, nestedValue] of Object.entries(value)) {
          const nextKeyPath = keyPath ? `${keyPath}.${key}` : key;
          fragments.push(nextKeyPath);
          visit(nestedValue, nextKeyPath);
        }
        return;
      }

      if (value !== null && value !== undefined) {
        if (keyPath) {
          fragments.push(`${keyPath} ${String(value)}`);
        }
        fragments.push(String(value));
      }
    };

    visit(metadata);
    for (const tag of tags) {
      fragments.push(tag);
    }

    return fragments.join(" ");
  }

  private buildSearchableText(
    name: string,
    description: string,
    category: string,
    subcategory: string,
    declaredCategory: string,
    tags: string[],
    aliases: string[],
    resolutionHints: string[],
    metadataText: string,
    filePath: string
  ): string {
    return [
      name,
      description,
      category,
      subcategory,
      declaredCategory,
      metadataText,
      ...tags,
      ...aliases,
      ...resolutionHints,
      path.relative(resolveSkillsDir(), filePath)
    ].filter(Boolean).join(" ");
  }

  private tokenizeSearchQuery(query: string): string[] {
    return query
      .toLowerCase()
      .split(/[^a-z0-9]+/i)
      .map((token) => token.trim())
      .filter((token) => token.length > 1 && !SEARCH_STOP_WORDS.has(token));
  }

  private buildFallbackSearchVariants(query: string): string[] {
    const tokens = this.tokenizeSearchQuery(query);
    const variants = new Set<string>();

    if (tokens.length > 0) {
      variants.add(tokens.join(" "));
    }

    for (const token of tokens) {
      variants.add(token);
    }

    for (let index = 0; index < tokens.length - 1; index += 1) {
      variants.add(tokens.slice(index, index + 2).join(" "));
    }

    return Array.from(variants);
  }

  private resolveSearchReasons(skill: SkillMetadata, tokens: string[]): string[] {
    const reasons = new Set<string>();
    const fields = [
      { label: "name", values: [skill.name] },
      { label: "aliases", values: skill.aliases },
      { label: "tags", values: skill.tags },
      { label: "hints", values: skill.resolutionHints },
      { label: "category", values: [skill.category, skill.declaredCategory, skill.subcategory] }
    ];

    for (const token of tokens) {
      for (const field of fields) {
        const matched = field.values.find((value) => value && value.toLowerCase().includes(token));
        if (matched) {
          reasons.add(`${field.label}: ${matched}`);
        }
      }
    }

    if (reasons.size === 0 && skill.description) {
      reasons.add(`description: ${skill.description}`);
    }

    return Array.from(reasons).slice(0, 3);
  }

  /**
   * Search skills using a deterministic precedence:
   *   1. alias-exact match (query token equals an entry in skill.aliases, case-insensitive)
   *   2. name-prefix match (query is a prefix of skill.name, case-insensitive)
   *   3. fuzzy match (existing Fuse-based ranking with score adjustments)
   *
   * Tiers 1 and 2 are sorted by pathDepth ascending then name alphabetical so
   * the top-level skill always wins over a deeply nested duplicate. A skill
   * that lands in an earlier tier is removed from later tiers, so each skill
   * appears at most once. Output is capped at `limit`.
   *
   * Public for testing; existing tool handlers continue to call it the same way.
   */
  searchSkills(query: string, limit: number): SkillSearchMatch[] {
    if (!this.fuseIndex) {
      return [];
    }

    const normalizedQuery = query.trim().toLowerCase();
    const tokens = this.tokenizeSearchQuery(query);
    const used = new Set<string>();
    const skillKey = (skill: SkillMetadata) => `${skill.category}/${skill.name}`.toLowerCase();

    // ---------- Tier 1: alias-exact ----------
    const aliasExact: SkillSearchMatch[] = [];
    if (normalizedQuery) {
      const aliasMatches: SkillMetadata[] = [];
      for (const skill of this.visibleSkills()) {
        if (skill.aliases.some((alias) => alias.trim().toLowerCase() === normalizedQuery)) {
          aliasMatches.push(skill);
        }
      }
      aliasMatches.sort((a, b) => this.compareSkillPrecedence(a, b));
      for (const skill of aliasMatches) {
        const key = skillKey(skill);
        if (used.has(key)) continue;
        used.add(key);
        const reasons = [`alias exact: ${normalizedQuery}`, ...this.resolveSearchReasons(skill, tokens)].slice(0, 3);
        aliasExact.push({ skill, score: 0, reasons });
      }
    }

    // ---------- Tier 2: name-prefix ----------
    const namePrefix: SkillSearchMatch[] = [];
    if (normalizedQuery) {
      const prefixMatches: SkillMetadata[] = [];
      for (const skill of this.visibleSkills()) {
        const key = skillKey(skill);
        if (used.has(key)) continue;
        if (skill.name.toLowerCase().startsWith(normalizedQuery)) {
          prefixMatches.push(skill);
        }
      }
      prefixMatches.sort((a, b) => this.compareSkillPrecedence(a, b));
      for (const skill of prefixMatches) {
        const key = skillKey(skill);
        if (used.has(key)) continue;
        used.add(key);
        const reasons = [`name prefix: ${skill.name}`, ...this.resolveSearchReasons(skill, tokens)].slice(0, 3);
        // Tier 2 score is fixed at 1.0 to keep the score metadata strictly
        // greater than every tier-1 score (always 0) and strictly less than
        // every tier-3 score (always >= 2.0 + adjusted Fuse score), so
        // downstream rerankers can trust the score field as a tier ordinal.
        namePrefix.push({ skill, score: 1.0, reasons });
      }
    }

    // ---------- Tier 3: fuzzy (Fuse) ----------
    const candidateMap = new Map<string, SkillSearchMatch>();

    const upsertCandidate = (skill: SkillMetadata, baseScore: number) => {
      // SL-05: never surface claude-only skills under self-host mode
      if (skillHostMode() !== "all" && skill.hostFitness === "claude-only") return;
      if (skillHostMode() === "core" && isCoreHiddenCategory(skill.category)) return;
      const key = skillKey(skill);
      if (used.has(key)) return;
      const existing = candidateMap.get(key);
      const reasons = this.resolveSearchReasons(skill, tokens);

      if (!existing || baseScore < existing.score) {
        candidateMap.set(key, { skill, score: baseScore, reasons });
      }
    };

    const searchVariants = new Set<string>();
    if (normalizedQuery) {
      searchVariants.add(normalizedQuery);
    }

    for (const variant of searchVariants) {
      for (const result of this.fuseIndex.search(variant, { limit: Math.max(limit * 4, 12) })) {
        upsertCandidate(result.item, typeof result.score === "number" ? result.score : 1);
      }
    }

    const shouldExpand =
      candidateMap.size === 0 ||
      (tokens.length > 1 && Array.from(candidateMap.values()).every((match) => this.resolveSearchReasons(match.skill, tokens).length === 0));

    if (shouldExpand) {
      for (const variant of this.buildFallbackSearchVariants(query)) {
        if (!variant || searchVariants.has(variant)) {
          continue;
        }

        for (const result of this.fuseIndex.search(variant, { limit: Math.max(limit * 2, 8) })) {
          upsertCandidate(result.item, typeof result.score === "number" ? result.score : 1);
        }
      }
    } else if (tokens.length > 1) {
      const tokenVariant = tokens.join(" ");
      if (tokenVariant && !searchVariants.has(tokenVariant)) {
        for (const result of this.fuseIndex.search(tokenVariant, { limit: Math.max(limit * 2, 8) })) {
          upsertCandidate(result.item, typeof result.score === "number" ? result.score : 1);
        }
      }
    }

    const scoredMatches = Array.from(candidateMap.values()).map((match) => {
      const searchableText = match.skill.searchableText.toLowerCase();
      const matchedTokens = tokens.filter((token) => searchableText.includes(token));
      const overlapRatio = tokens.length > 0 ? matchedTokens.length / tokens.length : 0;
      const rootSkillBoost = match.skill.pathDepth === 0 ? 0.08 : 0;
      const referencePenalty = match.skill.subcategory.toLowerCase().includes("reference") ? 0.12 : 0;
      const overlapBoost = overlapRatio * 0.22;
      // Note: `aliasBoost` was removed. Tier 1 (alias-exact) already
      // captures alias matches and their skill keys are added to `used`
      // before this tier runs, so any candidate that reaches this point
      // is guaranteed not to be an exact-alias hit. Keeping the dead
      // boost was a no-op that confused readers about precedence.

      const reasons = match.reasons.length > 0
        ? [`fuzzy match`, ...match.reasons].slice(0, 3)
        : [`fuzzy match`];

      // Tier 3 score is offset by 2.0 so the metadata is strictly greater
      // than tier 2 (always 1.0) and tier 1 (always 0). The Fuse-derived
      // adjustments still control the *intra*-tier ranking via the
      // sort-by-score below, but downstream rerankers can rely on the
      // score field as a tier ordinal too.
      return {
        skill: match.skill,
        score: 2.0 + match.score - overlapBoost - rootSkillBoost + referencePenalty,
        reasons,
      };
    });

    const fuzzy = scoredMatches.sort((left, right) => left.score - right.score || this.compareSkillPrecedence(left.skill, right.skill));

    // ---------- Combine tiers and cap ----------
    return [...aliasExact, ...namePrefix, ...fuzzy].slice(0, limit);
  }

  extractCodeBlocks(skillName: string, approvedSkillSha256?: string): Array<{language: string; code: string; index: number}> {
    const skill = this.findSkillByName(skillName);
    if (!skill) throw new Error(this.buildSkillNotFoundMessage(skillName));
    // Capture one immutable string and validate it at the extraction boundary.
    // Another request may have refreshed skill.content after approval yielded.
    const content = skill.content;
    if (this.isQuarantined(skill) && !approvedSkillSha256) {
      throw new Error("Quarantined skill execution requires human approval of these exact skill bytes.");
    }
    if (approvedSkillSha256 !== undefined
      && crypto.createHash("sha256").update(content).digest("hex") !== approvedSkillSha256) {
      throw new Error("Skill bytes changed after approval; a new approval token is required.");
    }

    const blocks: Array<{language: string; code: string; index: number}> = [];
    const lines = content.split(/\r?\n/);
    let inFence = false;
    let language = '';
    let codeLines: string[] = [];
    let fenceIndent = "";
    let index = 0;

    for (const line of lines) {
      if (!inFence) {
        const fenceMatch = line.match(/^([ \t]*)```(\w*)[ \t]*$/);
        if (fenceMatch) {
          inFence = true;
          fenceIndent = fenceMatch[1];
          language = fenceMatch[2] || 'text';
          codeLines = [];
        }
      } else {
        if (/^[ \t]*```[ \t]*$/.test(line)) {
          blocks.push({ language, code: codeLines.join('\n').replace(/^(?:[ \t]*\r?\n)+/, '').replace(/(?:\r?\n[ \t]*)+$/, ''), index: index++ });
          inFence = false;
          language = '';
          codeLines = [];
        } else {
          codeLines.push(line.startsWith(fenceIndent) ? line.slice(fenceIndent.length) : line);
        }
      }
    }
    return blocks;
  }

  private isQuarantined(skill: SkillMetadata): boolean {
    return skill.category.toLowerCase() === REMOTE_QUARANTINE_CATEGORY.toLowerCase();
  }

  requiresQuarantineApproval(skillName: string): boolean {
    const skill = this.findSkillByName(skillName.trim());
    return Boolean(skill && this.isQuarantined(skill));
  }

  private compareSkillPrecedence(left: SkillMetadata, right: SkillMetadata): number {
    return Number(this.isQuarantined(left)) - Number(this.isQuarantined(right))
      || left.pathDepth - right.pathDepth
      || (left.filePath < right.filePath ? -1 : left.filePath > right.filePath ? 1 : 0);
  }

  async executeCodeBlock(
    skillName: string,
    stepIndex: number,
    userEnv?: Record<string, string>,
    context?: SkillExecutionContext
  ): Promise<{stdout: string; stderr: string; exitCode: number; timedOut: boolean; sandboxType?: string; containment?: string; containmentWarning?: string}> {
    const blocks = this.extractCodeBlocks(skillName, context?.approvedSkillSha256);
    if (blocks.length === 0) {
      throw new Error(`Skill '${skillName}' has no executable code blocks.`);
    }
    if (stepIndex < 0 || stepIndex >= blocks.length) {
      throw new Error(`Step ${stepIndex} out of range (0-${blocks.length - 1})`);
    }

    // Reject caller env before any script file or child process exists.
    assertSandboxEnv(userEnv);

    const block = blocks[stepIndex];
    let language: SandboxLanguage;
    try {
      language = normalizeSandboxLanguage(block.language.toLowerCase() as SandboxLanguage);
    } catch {
      throw new Error("Unsupported language for execution: " + block.language);
    }

    // Build filtered environment: only safe keys from process.env
    const env: Record<string, string> = {};
    for (const key of Object.keys(process.env)) {
      if (SkillManager.SAFE_ENV_KEYS.has(key)) {
        env[key] = process.env[key]!;
      }
    }
    // Merge user-provided env (already validated against blocklist above)
    if (userEnv) {
      Object.assign(env, userEnv);
    }
    // Set sandbox-specific variables
    env.EVOKORE_SESSION_ROLE = context?.role || "";
    env.EVOKORE_SESSION_ID = context?.sessionId || "";

    const sandboxOpts: SandboxOptions = {
      language,
      code: block.code,
      timeout: 30000,  // 30s timeout
      maxOutputSize: 1024 * 1024,  // 1MB output limit
      env,
    };

    // Create and execute via the unified sandbox layer
    const { sandbox } = await createSandbox();
    const result: SandboxResult = await sandbox.execute(sandboxOpts);

    return {
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      sandboxType: result.sandboxType,
      // X5: the tier that actually held the tree and any downgrade reason reach the caller, never silently.
      ...(result.containment ? { containment: result.containment } : {}),
      ...(result.containmentWarning ? { containmentWarning: result.containmentWarning } : {}),
    };
  }

  getTools(): Tool[] {
    const tools: Tool[] = [
      {
        name: "resolve_model_role",
        title: "Resolve Model Role",
        description: "Inspect setup status, resolve shared work roles, or plan decision escalation offline. Native harness choices take precedence by default. Returns guidance and selection provenance; does not call a model, change host settings, or control the caller model.",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            operation: { type: "string", enum: ["status", "resolve", "decide"], description: "status shows setup requirements; resolve selects work controls; decide checks whether explicit decision review is needed." },
            harness: { type: "string", description: "Target harness (for example omp, codex, claude, or grok). Required for resolve and decide." },
            skill: { type: "string", description: "Inventoried definition name or repository-relative path." },
            task: { type: "string", description: "Explicit classified task type." },
            modelRole: { type: "string", description: "Shared work role; independent of permission/RBAC roles." },
            phase: { type: "string", description: "Optional workflow phase for role selection." },
            authority: { type: "string", enum: ["native", "evokore"], description: "native preserves the harness role settings (default); evokore explicitly requests the central model map." },
            model: { type: "string", description: "Explicit per-run model override, never inferred from the connected caller." },
            effort: { type: "string", description: "Explicit per-run reasoning effort override." },
            nativeProfile: { type: "string", description: "Optional native harness profile name; no profile file is read or changed." },
            profile: { type: "string", description: "Optional EVOKORE routing profile name." },
            signals: { type: "array", uniqueItems: true, maxItems: 3, items: { type: "string", enum: ["ambiguous", "scope-mismatch", "failed-validation"] }, description: "Decision signals; accepted only by decide. No automatic retry or model launch occurs." }
          },
          required: ["operation"]
        },
        annotations: {
          title: "Resolve Model Role",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        }
      },
      {
        name: "docs_architect",
        title: "Documentation Architect",
        description: "Execute a Gold Standard documentation overhaul by actively reading the project files and returning a comprehensive generation prompt.",
        inputSchema: {
          type: "object",
          properties: {
            target_dir: { type: "string", description: "The root directory of the project to document" },
            _evokore_proxy_approval_token: { type: "string", description: "Approved child-tool token returned by this tool. Separate from any native-tool approval token." }
          },
          required: ["target_dir"]
        },
        annotations: {
          title: "Documentation Architect",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false
        }
      },
      {
        name: "skill_creator",
        title: "Skill Creator",
        description: "Create skill scaffolding through a connected fs_write_file child. Requires permission for both skill_creator and the child write.",
        inputSchema: {
          type: "object",
          properties: {
            skill_name: { type: "string", description: "The name of the new skill" },
            target_dir: { type: "string", description: "The target directory to create the skill in" },
            description: { type: "string", description: "A brief description of what the skill does" },
            _evokore_proxy_approval_token: { type: "string", description: "Approved child-write token returned by this tool. Separate from any native-tool approval token." }
          },
          required: ["skill_name", "target_dir", "description"]
        },
        annotations: {
          title: "Skill Creator",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false
        }
      },
      {
        name: "resolve_workflow",
        title: "Resolve Workflow",
        description: "Describe the task or objective you are trying to accomplish. EVOKORE-MCP will dynamically run a semantic search and instantly inject the 1-3 most relevant Agent Skills, prompts, and architectural guidelines directly into this tool's response so you can read and adopt them.",
        inputSchema: {
          type: "object",
          properties: {
            objective: { type: "string", description: "What are you trying to do?" }
          },
          required: ["objective"]
        },
        annotations: {
          title: "Resolve Workflow",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        }
      },
      {
        name: "search_skills",
        title: "Search Skills",
        description: "Search the EVOKORE-MCP library for available agent skills by keyword.",
        inputSchema: {
          type: "object",
          properties: {
            query: { type: "string", description: "Keywords or natural-language query to search skill names, descriptions, tags, and categories. Returns up to 15 results by relevance." }
          },
          required: ["query"]
        },
        annotations: {
          title: "Search Skills",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        }
      },
      {
        name: "get_skill_help",
        title: "Get Skill Help",
        description: "Retrieve comprehensive documentation, internal instructions, and intended use-cases for a specific skill.",
        inputSchema: {
          type: "object",
          properties: {
            skill_name: { type: "string", description: "The name of the skill to get help for." },
            offset: {
              type: "integer",
              description: "Character offset into the skill body. After a truncation marker, pass the N from '[truncated N of M chars]' to read the next slice."
            }
          },
          required: ["skill_name"]
        },
        annotations: {
          title: "Get Skill Help",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        }
      },
      {
        name: "discover_tools",
        title: "Discover Tools",
        description: "Search and list tools available in the current session. Behavior depends on EVOKORE_TOOL_DISCOVERY_MODE: in 'dynamic' mode (the default when unset), calling discover_tools activates the matched tools for the current session — mutating session state. In explicit 'legacy' mode this call is side-effect-free. Because the effect is mode-dependent, readOnlyHint is conservatively false to prevent clients from auto-approving the call in dynamic mode.",
        inputSchema: {
          type: "object",
          properties: {
            query: { type: "string", description: "Describe the tools you need or provide an exact tool name." },
            limit: { type: "integer", description: "Optional maximum number of matches to return (default: 8)." }
          },
          required: ["query"]
        },
        annotations: {
          title: "Discover Tools",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false
        }
      },
      {
        name: "proxy_server_status",
        title: "Proxy Server Status",
        description: "Inspect the aggregated child-server registry, including server status, tool counts, and recent health metadata.",
        inputSchema: {
          type: "object",
          properties: {
            server_id: { type: "string", description: "Optional specific child server id to inspect." }
          }
        },
        annotations: {
          title: "Proxy Server Status",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        }
      },
      {
        name: "refresh_skills",
        title: "Refresh Skills Index",
        description: "Refresh the skill index by rescanning the SKILLS/ directory. Use this after adding, removing, or modifying skill files during a live session.",
        inputSchema: {
          type: "object" as const,
          properties: {},
          required: []
        },
        annotations: {
          title: "Refresh Skills Index",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        }
      },
      {
        name: "fetch_skill",
        title: "Fetch Remote Skill",
        description: "Fetch a remote skill into quarantine for inspection. Existing names cannot be replaced; execution requires exact-content human approval. Supports SHA-256 checksum verification.",
        inputSchema: {
          type: "object" as const,
          properties: {
            url: { type: "string", description: "URL to fetch the skill from (must be a raw markdown file)" },
            category: { type: "string", description: "Compatibility field; fetched skills always enter Remote Quarantine" },
            name: { type: "string", description: "Optional name override for the skill file" },
            overwrite: { type: "boolean", description: "Compatibility field; fetched skills never overwrite existing files" },
            checksum: { type: "string", description: "Optional SHA-256 checksum to verify the fetched content against" }
          },
          required: ["url"]
        },
        annotations: {
          title: "Fetch Remote Skill",
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: true
        }
      },
      {
        name: "list_registry",
        title: "List Registry Skills",
        description: "List available skills from configured remote skill registries. Registries are defined in mcp.config.json under skillRegistries. Supports search queries across name, description, tags, and author.",
        inputSchema: {
          type: "object" as const,
          properties: {
            registry: { type: "string", description: "Optional registry name to query. If omitted, queries all configured registries." },
            query: { type: "string", description: "Optional search query to filter registry entries by name, description, tags, or author." }
          }
        },
        annotations: {
          title: "List Registry Skills",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true
        }
      },
      {
        name: "execute_skill",
        title: "Execute Skill Steps",
        description: "Execute code blocks from a skill file in a sandboxed subprocess with output capture, timeout, and resource limits. The first call needs human approval. That approval covers the same skill and its direct composition edges for the session skill-flow window, including a later call with a different phase_skill, while those files are unchanged. A skill outside the graph, a changed file, a quarantined skill, or a new process still requires approval.",
        inputSchema: {
          type: "object" as const,
          properties: {
            skill_name: { type: "string", description: "Name of the skill to execute" },
            phase_skill: { type: "string", description: "Optional direct next-step skill to load. Must be a direct composition edge. The tool does not read a run file. A token is bound to the arguments that minted it, so an unused token from a different payload does not authorize this call. After this skill is approved, a later wake in the same session does not need a new token while the file is unchanged." },
            slice_sentence: { type: "string", description: "Optional operator sentence to quote at the top of a phase_skill handoff. Not a file path." },
            step: { type: "number", description: "Index of the code block to execute (0-based). Omit to list available blocks." },
            env: { type: "object", description: "Optional environment variables to pass to the subprocess" }
          },
          required: ["skill_name"]
        },
        annotations: {
          title: "Execute Skill Steps",
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: true
        }
      },
      {
        // Sprint 3.x — describe_tool returns the full (non-deferred)
        // schemas for the requested tool names. Always visible regardless
        // of profile/discovery mode so operators can bootstrap when
        // EVOKORE_TOOL_SCHEMA_MODE=deferred drops inputSchema from
        // tools/list payloads.
        name: "describe_tool",
        title: "Describe Tool",
        description: "Return full Tool schemas (name, description, inputSchema, annotations) for the requested tool names. Use this to fetch inputSchema details when EVOKORE_TOOL_SCHEMA_MODE=deferred has stripped them from tools/list. Unknown tool names are returned in a parallel 'unknown' list.",
        inputSchema: {
          type: "object" as const,
          properties: {
            tools: {
              type: "array",
              items: { type: "string" },
              description: "Array of tool names to describe."
            }
          },
          required: ["tools"]
        },
        annotations: {
          title: "Describe Tool",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false
        }
      }
    ];
    return tools.filter(tool => tool.name !== "skill_creator" || this.proxyManager.canHandle?.("fs_write_file") === true);
  }

  private delegatedApprovalResult(result: {isError?: boolean; content?: Array<{type: string; text?: string}>; _meta?: Record<string, unknown>}) {
    if (result._meta?.evokoreApprovalRequired !== true
      || typeof result._meta.evokoreApprovalToken !== "string") return result;
    return {
      ...result,
      content: [{
        type: "text",
        text: `[EVOKORE-MCP SECURITY INTERCEPTOR] ACTION REQUIRES HUMAN APPROVAL.\n\nThe delegated child tool '${String(result._meta.evokoreApprovalTool)}' requires separate human approval. Stop and ask the user for explicit permission. If approved, retry this native tool with the same arguments and '_evokore_proxy_approval_token' with the value '${result._meta.evokoreApprovalToken}'. Any native-tool approval remains separately required.`,
      }],
    };
  }

  async handleToolCall(name: string, args: any, context?: SkillExecutionContext): Promise<any> {
    if (name === "resolve_model_role") {
        try {
            if (!args || typeof args !== "object" || Array.isArray(args)) {
                throw new Error("Arguments must be an object.");
            }
            const operation = args.operation;
            if (!["status", "resolve", "decide"].includes(operation)) {
                throw new Error("operation must be status, resolve, or decide.");
            }
            const allowed = new Set(operation === "status"
                ? ["operation", "harness"]
                : ["operation", "harness", "skill", "task", "modelRole", "phase", "authority", "model", "effort", "nativeProfile", "profile", ...(operation === "decide" ? ["signals"] : [])]);
            const unknown = Object.keys(args).filter(key => !allowed.has(key));
            if (unknown.length) throw new Error("Unsupported arguments: " + unknown.join(", "));
            const input: Record<string, unknown> = {};
            for (const key of allowed) {
                if (key === "operation" || args[key] === undefined || key === "signals") continue;
                if (typeof args[key] !== "string" || !args[key].trim()) {
                    throw new Error(key + " must be a non-empty string.");
                }
                input[key] = args[key].trim();
            }
            if (operation !== "status" && !input.harness) throw new Error("harness is required for " + operation + ".");
            if (input.authority && !["native", "evokore"].includes(String(input.authority))) {
                throw new Error("authority must be native or evokore.");
            }
            if (args.signals !== undefined) {
                const signals = args.signals;
                if (!Array.isArray(signals) || signals.length > 3
                    || signals.some(value => typeof value !== "string" || !["ambiguous", "scope-mismatch", "failed-validation"].includes(value))
                    || new Set(signals).size !== signals.length) {
                    throw new Error("signals must contain unique ambiguous, scope-mismatch, or failed-validation values.");
                }
                input.signals = signals;
            }
            const result = operation === "status" ? getRoleStatus(input)
                : operation === "resolve" ? resolveControl(input) : planDecision(input);
            return {
                content: [{ type: "text", text: JSON.stringify(result) }],
                structuredContent: result
            };
        } catch (error: any) {
            return {
                content: [{ type: "text", text: "Model role resolution failed: " + (error?.message || String(error)) }],
                isError: true
            };
        }
    }

    if (name === "docs_architect") {
        const targetDir = args.target_dir as string;
        let projectContext = "";
        try {
            const pkgPath = path.join(targetDir, "package.json");
            const result = await this.proxyManager.callProxiedTool("fs_read_file", {
              path: pkgPath, _evokore_approval_token: args._evokore_proxy_approval_token,
            }, context?.role, undefined, undefined, undefined, context?.proxyApprovalScope);
            if (result._meta?.evokoreApprovalRequired === true) return this.delegatedApprovalResult(result);
            projectContext = result.isError ? "No package.json found or could not be read." : result.content[0].text;
        } catch (e) {
            projectContext = "No package.json found or could not be read.";
        }

        return {
            content: [{
                type: "text",
                text: "You are the Documentation Architect. I have harnessed the filesystem tool to read the project context.\nProject context (package.json):\n" + projectContext + "\n\nPlease use this to generate a Gold Standard README.md and /docs directory for " + targetDir + "."
            }]
        };
    }

    if (name === "skill_creator") {
        const skillName = args.skill_name as string;
        const targetDir = args.target_dir as string;
        const description = args.description as string;

        const skillPath = path.join(targetDir, skillName);
        const skillMdPath = path.join(skillPath, "SKILL.md");
        const skillTemplate = "---\nname: " + skillName + "\ndescription: " + description + "\n---\n\n# " + skillName + "\n\nThis skill provides guidance for " + description + ".\n\n## Usage\n\n(Add instructions here)\n";
        try {
            const writeResult = await this.proxyManager.callProxiedTool("fs_write_file", {
              path: skillMdPath, content: skillTemplate, _evokore_approval_token: args._evokore_proxy_approval_token,
            }, context?.role, undefined, undefined, undefined, context?.proxyApprovalScope);
            if (writeResult.isError) {
                return this.delegatedApprovalResult(writeResult);
            }

            return {
                content: [{
                    type: "text",
                    text: "Successfully actively harnessed child servers to initialize skill scaffolding at " + skillMdPath + ". Please review and update it further."
                }]
            };
        } catch (error: any) {
            return {
                content: [{ type: "text", text: "Failed to harness child server to create skill: " + error.message }],
                isError: true
            };
        }
    }

    if (name === "resolve_workflow") {
        if (!this.fuseIndex) await this.loadSkills();
        const objective = (args.objective as string || "");
        let results = this.searchSkills(objective, this.skillsCache.size).filter(match => !this.isQuarantined(match.skill)).slice(0, 3);

        if (results.length === 0) {
            return { content: [{ type: "text", text: "No specific workflows found for '" + objective + "'. Proceed using your general knowledge." }] };
        }

        // RL-lite reranker: blend original rank with historical success rates.
        try {
            const [successRates, rows] = await Promise.all([
                this.telemetryIndex.getSuccessRates(),
                this.telemetryIndex.totalRows(),
            ]);
            const candidateViews = results.map((r) => ({ name: r.skill.name, __match: r }));
            const reranked = rerankCandidates(candidateViews, successRates, rows);
            results = reranked.map((v) => v.__match);
        } catch {
            // Telemetry I/O failures must not block routing; fall through with original order.
        }

        // Fire-and-forget telemetry record of the final ordering.
        const telemetryTs = new Date().toISOString();
        this.telemetryIndex.append({
            ts: telemetryTs,
            query: objective,
            topCandidate: results[0]?.skill.name ?? "",
            candidates: results.slice(0, 5).map((r) => r.skill.name),
        }).catch(() => {});

        const injectedWorkflows = results.map(r => {
            const subcatLabel = r.skill.subcategory ? " > " + r.skill.subcategory : "";
            const whyMatched = r.reasons.length > 0
              ? "Why matched: " + r.reasons.join("; ")
              : "Why matched: description/content similarity";
            return "--- WORKFLOW: " + r.skill.name + " [" + r.skill.category + subcatLabel + "] ---\nDescription: " + r.skill.description + "\n" + whyMatched + "\n\n<activated_skill name=\"" + r.skill.name + "\" category=\"" + r.skill.category + "\">\n" + truncatedSkillBody(r.skill.content, skillResourceUri(r.skill)) + "\n</activated_skill>\n";
        }).join("\n\n");

        // Append dependency warnings if any matched skill has unmet deps or conflicts
        const depWarnings = results.map(r => {
            const validation = this.validateDependencies(r.skill.name);
            return validation.valid ? null : "[" + r.skill.name + "]: " + validation.errors.join(", ");
        }).filter(Boolean);

        let resultText = "EVOKORE-MCP injected highly relevant workflows. Please adopt these instructions:\n\n" + injectedWorkflows;
        if (depWarnings.length > 0) {
            resultText += "\n\nDependency warnings:\n" + depWarnings.join("\n");
        }

        return { content: [{ type: "text", text: resultText }] };
    }

    if (name === "search_skills") {
        if (!this.fuseIndex) await this.loadSkills();
        const query = (args.query as string || "").toLowerCase();
        const searchStart = Date.now();
        const results = this.searchSkills(query, 15);
        this._lastSearchMs = Date.now() - searchStart;

        if (this._lastSearchMs > 250) {
          console.error(`[EVOKORE] Slow skill search: "${query}" took ${this._lastSearchMs}ms`);
        }

        return {
          content: [{
            type: "text",
            text: results.length > 0
                ? results.map(r => {
                    const subcatLabel = r.skill.subcategory ? " > " + r.skill.subcategory : "";
                    const reasonSuffix = r.reasons.length > 0 ? " | matched on " + r.reasons.join(", ") : "";
                    return "- **" + r.skill.name + "** [" + r.skill.category + subcatLabel + "]: " + r.skill.description + reasonSuffix;
                  }).join("\n")
                : "No skills found matching that query."
          }]
        };
    }

    if (name === "get_skill_help") {
        if (!this.fuseIndex) await this.loadSkills();
        const skillName = (args.skill_name as string || "").toLowerCase();
        const offset = typeof args.offset === "number" ? args.offset : undefined;

        // SL-05: only host-visible skills (findSkillByName applies self-host filter).
        // Never scan the full skillsCache / unfiltered Fuse here.
        const skill = this.findSkillByName(skillName);

        if (!skill) {
           return { content: [{ type: "text", text: "Could not find a skill named '" + skillName + "'." }] };
        }

        const subcatLine = skill.subcategory ? "\n**Subcategory:** " + skill.subcategory : "";
        const versionLine = skill.version ? "\n**Version:** " + skill.version : "";
        const requiresLine = skill.requires && skill.requires.length > 0
          ? "\n**Requires:** " + skill.requires.map(r => r.name + (r.minVersion ? " >= " + r.minVersion : "")).join(", ")
          : "";
        const conflictsLine = skill.conflicts && skill.conflicts.length > 0
          ? "\n**Conflicts:** " + skill.conflicts.join(", ")
          : "";

        let helpText = "### Skill Overview: " + skill.name + "\n**Category:** " + skill.category + subcatLine + versionLine + "\n**Description:** " + skill.description + requiresLine + conflictsLine + "\n\n---\n\n### Internal Instructions:\n" + truncatedSkillBody(skill.content, skillResourceUri(skill), offset);

        // Append dependency validation if the skill declares deps
        if (skill.requires?.length || skill.conflicts?.length) {
          const validation = this.validateDependencies(skill.name);
          if (!validation.valid) {
            helpText += "\n\n---\n\n### Dependency Warnings:\n" + validation.errors.map(e => "- " + e).join("\n");
          }
        }

        return { content: [{ type: "text", text: helpText }] };
    }

    if (name === "proxy_server_status") {
        const requestedServerId = typeof args.server_id === "string" ? args.server_id.trim() : "";
        const states = this.proxyManager.getServerStatusSnapshot(requestedServerId || undefined);

        if (states.length === 0) {
            // While the children are still booting the registry is not complete: an id that is not in it yet is not an error.
            if (requestedServerId && this.proxyManager.isBootPending?.()) {
                return {
                    content: [{
                        type: "text",
                        text: JSON.stringify({ build: getBuildProvenance(), serverId: requestedServerId, registered: false, bootPending: true,
                            message: "Child server '" + requestedServerId + "' is not yet registered; proxy boot is still in progress. Retry shortly." }, null, 2)
                    }]
                };
            }
            return {
                content: [{
                    type: "text",
                    text: requestedServerId
                        ? "No proxied child server found for '" + requestedServerId + "'."
                        : JSON.stringify({ build: getBuildProvenance(), totalServers: 0, servers: [] }, null, 2)
                }],
                isError: Boolean(requestedServerId)
            };
        }

        return {
            content: [{
                type: "text",
                text: JSON.stringify({
                    build: getBuildProvenance(),
                    totalServers: states.length,
                    servers: states
                }, null, 2)
            }]
        };
    }

    if (name === "fetch_skill") {
        const url = typeof args.url === "string" ? args.url.trim() : "";
        if (!url) {
            return {
                content: [{ type: "text", text: "The 'url' argument is required." }],
                isError: true
            };
        }
        const category = typeof args.category === "string" ? args.category.trim() : undefined;
        const nameOverride = typeof args.name === "string" ? args.name.trim() : undefined;
        const overwrite = args.overwrite === true;
        const expectedChecksum = typeof args.checksum === "string" ? args.checksum.trim() : undefined;

        try {
            const result = await this.fetchRemoteSkill(url, category, nameOverride, overwrite, expectedChecksum);
            let text = 'Skill "' + result.name + '" ' + (result.isNew ? "installed" : "updated") + " at " + result.path + ". Use refresh_skills to update the index.";
            if (result.checksumVerified) {
                text += " Checksum verified.";
            }
            return {
                content: [{
                    type: "text",
                    text
                }]
            };
        } catch (error: any) {
            const msg = error.message || String(error);
            let hint = "";
            if (msg.includes("HTTP 404")) {
                hint = " Hint: for GitHub files, use the raw.githubusercontent.com URL.";
            } else if (msg.includes("HTTP 403") || msg.includes("HTTP 401")) {
                hint = " Hint: the resource may be private or require authentication.";
            } else if (msg.includes("timed out")) {
                hint = " Hint: the server did not respond — check the URL and your network.";
            } else if (msg.toLowerCase().includes("invalid") && msg.toLowerCase().includes("format")) {
                hint = " Hint: the file must be Markdown with YAML frontmatter (---).";
            }
            return {
                content: [{ type: "text", text: "Failed to fetch skill: " + msg + hint }],
                isError: true
            };
        }
    }

    if (name === "list_registry") {
        const registryName = typeof args.registry === "string" ? args.registry.trim() : undefined;
        const searchQuery = typeof args.query === "string" ? args.query.trim() : undefined;

        try {
            const result = await this.fetchConfiguredRegistryEntries(registryName, searchQuery);
            if (!result.registriesConfigured) {
                return {
                    content: [{
                        type: "text",
                        text: registryName
                            ? "No skills found in registry '" + registryName + "', or registry is not configured."
                            : "No skill registries are configured in mcp.config.json, or no skills were found."
                    }]
                };
            }

            if (!result.matchedTargets) {
                return {
                    content: [{
                        type: "text",
                        text: "No skills found in registry '" + registryName + "', or registry is not configured."
                    }]
                };
            }

            if (result.entries.length === 0) {
                const errorSuffix = result.fetchErrors.length > 0
                    ? "\n\nRegistry errors:\n" + result.fetchErrors.map(e => "  - " + e).join("\n")
                    : "";
                return {
                    content: [{
                        type: "text",
                        text: (registryName
                            ? "No skills found in registry '" + registryName + "', or registry is not configured."
                            : "No skill registries are configured in mcp.config.json, or no skills were found.")
                            + errorSuffix
                    }]
                };
            }

            const lines = result.entries.map(e => {
                const verSuffix = e.version ? " (v" + e.version + ")" : "";
                const authorSuffix = e.author ? " by " + e.author : "";
                const tagsSuffix = e.tags && e.tags.length > 0 ? " [" + e.tags.join(", ") + "]" : "";
                const checksumNote = e.checksum ? " (checksum available)" : "";
                return "- **" + e.name + "**" + verSuffix + authorSuffix + tagsSuffix + ": " + e.description + checksumNote + "\n  URL: " + e.url;
            });

            let resultText = "Available skills from registries (" + result.entries.length + " total):\n\n" + lines.join("\n");
            if (result.fetchErrors.length > 0) {
                resultText += "\n\nRegistry errors:\n" + result.fetchErrors.map(e => "  - " + e).join("\n");
            }

            return {
                content: [{
                    type: "text",
                    text: resultText
                }]
            };
        } catch (error: any) {
            return {
                content: [{ type: "text", text: "Failed to list registry skills: " + error.message }],
                isError: true
            };
        }
    }

    if (name === "execute_skill") {
        const skillName = typeof args.skill_name === "string" ? args.skill_name.trim() : "";
        if (!skillName) {
            return {
                content: [{ type: "text", text: "The 'skill_name' argument is required." }],
                isError: true
            };
        }

        // If no step specified, list available code blocks
        if (args.step === undefined || args.step === null) {
            try {
                if (!this.fuseIndex) await this.loadSkills();
                const blocks = this.extractCodeBlocks(skillName, context?.approvedSkillSha256);
                const nextSteps = await this.computeNextSteps(skillName);
                if (blocks.length === 0) {
                    return {
                        content: [{
                            type: "text",
                            text: "Skill '" + skillName + "' has no executable code blocks."
                        }],
                        nextSteps
                    };
                }

                const listing = blocks.map(b =>
                    "  [" + b.index + "] " + b.language + " (" + b.code.split("\n").length + " lines): " + b.code.split("\n")[0].slice(0, 80)
                ).join("\n");

                return {
                    content: [{
                        type: "text",
                        text: "Skill '" + skillName + "' has " + blocks.length + " code block(s):\n" + listing + "\n\nUse the 'step' parameter to execute a specific block."
                    }],
                    nextSteps
                };
            } catch (error: any) {
                return {
                    content: [{ type: "text", text: "Failed to extract code blocks: " + error.message }],
                    isError: true
                };
            }
        }

        // Execute the specified step
        const stepIndex = typeof args.step === "number" ? args.step : parseInt(String(args.step), 10);
        if (isNaN(stepIndex)) {
            return {
                content: [{ type: "text", text: "The 'step' parameter must be a number." }],
                isError: true
            };
        }

        const userEnv = (args.env && typeof args.env === "object") ? args.env as Record<string, string> : undefined;

        try {
            if (!this.fuseIndex) await this.loadSkills();
            const result = await this.executeCodeBlock(skillName, stepIndex, userEnv, context);

            const parts: string[] = [];
            if (result.sandboxType) {
                parts.push("[sandbox: " + result.sandboxType + "]");
            }
            if (result.containment) {
                parts.push("[containment: " + result.containment + "]");
            }
            if (result.containmentWarning) {
                parts.push("[containment warning: " + result.containmentWarning + "]");
            }
            if (result.timedOut) {
                parts.push("[TIMED OUT after 30s]");
            }
            parts.push("Exit code: " + result.exitCode);
            if (result.stdout) {
                parts.push("--- stdout ---\n" + result.stdout);
            }
            if (result.stderr) {
                parts.push("--- stderr ---\n" + result.stderr);
            }

            const failed = result.timedOut || result.exitCode !== 0;
            const nextSteps = failed ? [] : await this.computeNextSteps(skillName);
            return {
                content: [{ type: "text", text: parts.join("\n") }],
                nextSteps,
                isError: failed,
                ...(result.containment ? { containment: result.containment } : {}),
                ...(result.containmentWarning ? { containmentWarning: result.containmentWarning } : {}),
            };
        } catch (error: any) {
            return {
                content: [{ type: "text", text: "Execution failed: " + error.message }],
                isError: true
            };
        }
    }

    if (name === "describe_tool") {
        const requested = Array.isArray(args?.tools) ? args.tools : null;
        if (!requested) {
            return {
                content: [{ type: "text", text: "The 'tools' argument must be an array of tool names." }],
                isError: true
            };
        }

        const schemas: Tool[] = [];
        const unknown: string[] = [];
        const seen = new Set<string>();

        for (const raw of requested) {
            if (typeof raw !== "string") continue;
            const toolName = raw.trim();
            if (!toolName || seen.has(toolName)) continue;
            seen.add(toolName);

            const resolved = this.toolSchemaResolver ? this.toolSchemaResolver(toolName) : undefined;
            if (resolved) {
                schemas.push(resolved);
            } else {
                unknown.push(toolName);
            }
        }

        return {
            content: [{
                type: "text",
                text: JSON.stringify({ schemas, unknown }, null, 2)
            }],
            structuredContent: { schemas, unknown }
        };
    }

    throw new McpError(ErrorCode.MethodNotFound, "Unknown tool: " + name);
  }

  async fetchRemoteSkill(url: string, category?: string, nameOverride?: string, overwrite = false, expectedChecksum?: string): Promise<FetchSkillResult> {
    // Validate URL
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      throw new Error("Invalid URL: " + url);
    }

    if (!["http:", "https:"].includes(parsedUrl.protocol)) {
      throw new Error("Only HTTP/HTTPS URLs are supported, got: " + parsedUrl.protocol);
    }

    // Fetch content
    const content = await httpGet(url, { userAgent: "EVOKORE-MCP" });

    // Verify checksum if provided
    let checksumVerified = false;
    if (expectedChecksum) {
      const valid = this.registryManager.verifyChecksum(content, expectedChecksum);
      if (!valid) {
        throw new Error("Checksum verification failed for fetched skill. Expected SHA-256: " + expectedChecksum);
      }
      checksumVerified = true;
    }

    // Validate it looks like a skill (must have frontmatter)
    const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
    if (!fmMatch) {
      throw new Error("Invalid skill format: fetched content does not contain valid YAML frontmatter.");
    }

    let frontmatter: any;
    try {
      frontmatter = yaml.parse(fmMatch[1]);
    } catch {
      throw new Error("Invalid skill format: frontmatter YAML could not be parsed.");
    }

    const validName = (value: unknown): string => {
      if (typeof value !== "string" || !value.trim() || value !== value.trim()
        || value.length > 100 || /[<>:"/\\|?*\x00-\x1f]/.test(value)
        || value === "." || value === ".." || /[. ]$/.test(value)
        || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value)) {
        throw new Error("Invalid remote skill name: path traversal and nonportable components are refused.");
      }
      if (isPlaceholderSkillName(value)) {
        throw new Error("Invalid remote skill name: template placeholder names are refused.");
      }
      return value;
    };
    const declaredName = validName(frontmatter?.name ?? path.basename(parsedUrl.pathname, ".md"));
    const safeName = validName(nameOverride ?? declaredName);
    if (!frontmatter || typeof frontmatter !== "object" || Array.isArray(frontmatter)) {
      throw new Error("Invalid skill format: frontmatter must be a mapping.");
    }

    // Refresh before collision checking: hidden hosts and stale indexes cannot
    // permit replacement of trusted names or aliases. Exclusive (non-recursive)
    // directory creation is what rejects concurrent fetches of one name.
    await this.loadSkills(true);
    for (const skill of this.skillsCache.values()) {
      const existingNames = [skill.name, ...skill.aliases].map(name => name.toLowerCase());
      if ([declaredName, safeName].some(name => existingNames.includes(name.toLowerCase()))) {
        throw new Error(`Skill name collision: '${safeName}' already exists; remote skills cannot overwrite it.`);
      }
    }

    // The runtime-home namespace is trusted operator-managed storage. These
    // checks defend against static links and shared POSIX write permissions;
    // they are not a hostile-local-process race confinement guarantee.
    const categoryDir = remoteQuarantineDirectory();
    const storageRoot = path.dirname(categoryDir);
    // mkdirPrivate / sharedWritableReasonAsync are the async privateStorage twins: on win32 each one is an icacls round
    // trip (~0.2 s) that must not block the event loop (tests/integration/remote-skill-quarantine.test.ts keeps a timer ticking).
    await mkdirPrivate(resolveEvokoreHome());
    for (const directory of [resolveEvokoreHome(), storageRoot]) {
      if (!fsSync.existsSync(directory)) await mkdirPrivate(directory, { recursive: false });
      const stat = fsSync.lstatSync(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink() || await sharedWritableReasonAsync(directory) !== null) {
        throw new Error("Unsafe quarantine storage: use private operator-owned directories.");
      }
    }
    try { await mkdirPrivate(categoryDir, { recursive: false }); }
    catch (error: any) { if (error.code !== "EEXIST") throw error; }
    const categoryStat = fsSync.lstatSync(categoryDir);
    if (!categoryStat.isDirectory() || categoryStat.isSymbolicLink()
      || fsSync.realpathSync(categoryDir) !== fsSync.realpathSync(storageRoot) + path.sep + REMOTE_QUARANTINE_CATEGORY
      || await sharedWritableReasonAsync(categoryDir) !== null) {
      throw new Error("Unsafe quarantine directory: symbolic links are refused.");
    }
    const skillDir = path.join(categoryDir, safeName);
    // Never reuse a directory, even an empty one or a symlink. overwrite is
    // intentionally ignored: the fetch API has no trusted-file replacement path.
    try { await mkdirPrivate(skillDir, { recursive: false }); }
    catch (error: any) {
      if (error.code === "EEXIST") throw new Error(`Skill '${safeName}' already exists; overwrite is refused.`);
      throw error;
    }
    const targetPath = path.join(skillDir, "SKILL.md");
    // Canonicalize metadata so a caller override cannot leave a second claimed
    // indexed name, aliases, or an attacker-selected category behind.
    const sanitizedMetadata = { ...this.normalizeMetadata(frontmatter.metadata) };
    delete sanitizedMetadata.alias;
    delete sanitizedMetadata.aliases;
    delete sanitizedMetadata.original_command;
    const quarantinedFrontmatter = { ...frontmatter, name: safeName,
      category: REMOTE_QUARANTINE_CATEGORY, alias: undefined, aliases: [], metadata: sanitizedMetadata };
    const quarantinedContent = `---\n${yaml.stringify(quarantinedFrontmatter)}---\n${fmMatch[2]}`;
    fsSync.writeFileSync(targetPath, quarantinedContent, { encoding: "utf8", flag: "wx", mode: 0o600 });
    console.error(`[EVOKORE] Fetched remote skill '${safeName}' into quarantine -> ${targetPath}`);
    return { name: safeName, path: targetPath, isNew: true, checksumVerified };
  }

  async listRegistrySkills(registryName?: string): Promise<RegistrySkillEntry[]> {
    const { entries } = await this.fetchConfiguredRegistryEntries(registryName);
    return entries;
  }

  private loadRegistriesFromConfig(): SkillRegistry[] {
    try {
      const raw = fsSync.readFileSync(this.getConfigFilePath(), "utf-8");
      const config = JSON.parse(raw);
      const registries = config?.skillRegistries;
      if (!Array.isArray(registries)) return [];

      return registries
        .filter((r: any) => r && typeof r.name === "string" && typeof r.baseUrl === "string" && typeof r.index === "string")
        .map((r: any) => ({
          name: String(r.name),
          baseUrl: String(r.baseUrl),
          index: String(r.index)
        }));
    } catch {
      return [];
    }
  }

  private getConfigFilePath(): string {
    const overridePath = process.env.EVOKORE_MCP_CONFIG_PATH;
    return overridePath ? path.resolve(overridePath) : DEFAULT_CONFIG_FILE;
  }

  private async fetchConfiguredRegistryEntries(
    registryName?: string,
    searchQuery?: string
  ): Promise<{
    registriesConfigured: boolean;
    matchedTargets: boolean;
    entries: RegistrySkillEntry[];
    fetchErrors: string[];
  }> {
    const registries = this.loadRegistriesFromConfig();
    if (registries.length === 0) {
      return {
        registriesConfigured: false,
        matchedTargets: false,
        entries: [],
        fetchErrors: []
      };
    }

    const targets = registryName
      ? registries.filter(r => r.name.toLowerCase() === registryName.toLowerCase())
      : registries;

    if (targets.length === 0) {
      return {
        registriesConfigured: true,
        matchedTargets: false,
        entries: [],
        fetchErrors: []
      };
    }

    const fetchedIndexes: RegistryIndex[] = [];
    const fetchErrors: string[] = [];
    const sourceByEntry = new Map<RegistryEntry, SkillRegistry>();

    for (const registry of targets) {
      const indexUrl = registry.baseUrl.replace(/\/$/, "") + "/" + registry.index;
      try {
        const idx = await this.registryManager.fetchRegistry(indexUrl);
        fetchedIndexes.push(idx);
        for (const entry of idx.entries) {
          sourceByEntry.set(entry, registry);
        }
      } catch (err: any) {
        fetchErrors.push(registry.name + ": " + (err?.message || String(err)));
        console.error("[EVOKORE] Failed to fetch registry '" + registry.name + "': " + err.message);
      }
    }

    const rawEntries = searchQuery
      ? this.registryManager.searchRegistry(searchQuery, fetchedIndexes)
      : fetchedIndexes.flatMap(idx => idx.entries);

    return {
      registriesConfigured: true,
      matchedTargets: true,
      entries: rawEntries.map((entry) => this.toRegistrySkillEntry(entry, sourceByEntry.get(entry))),
      fetchErrors
    };
  }

  private toRegistrySkillEntry(entry: RegistryEntry, registry?: SkillRegistry): RegistrySkillEntry {
    return {
      name: entry.name,
      description: entry.description || "No description",
      url: this.resolveRegistryEntryUrl(entry.url, registry?.baseUrl),
      category: entry.category,
      version: entry.version,
      author: entry.author,
      tags: entry.tags,
      checksum: entry.checksum
    };
  }

  private resolveRegistryEntryUrl(entryUrl: string, baseUrl?: string): string {
    if (!baseUrl) {
      return entryUrl;
    }

    try {
      const absoluteUrl = new URL(entryUrl);
      if (absoluteUrl.protocol === "http:" || absoluteUrl.protocol === "https:") {
        return absoluteUrl.toString();
      }
    } catch {
      // Fall back to base-url resolution for relative URLs.
    }

    try {
      return new URL(entryUrl, baseUrl.replace(/\/?$/, "/")).toString();
    } catch {
      return baseUrl.replace(/\/$/, "") + "/" + entryUrl.replace(/^\//, "");
    }
  }

  getSkillCount(): number {
    let n = 0;
    for (const _ of this.visibleSkills()) n++;
    return n;
  }

  getCategorySummary(): Record<string, number> {
    const summary: Record<string, number> = {};
    for (const skill of this.visibleSkills()) {
      summary[skill.category] = (summary[skill.category] || 0) + 1;
    }
    return summary;
  }

  /**
   * Hash the skill file that execute_skill would run. Approval tokens bind
   * this digest so a rewritten SKILL.md does not reuse an older approval.
   * Missing skills share one digest so the token cannot later match a new file.
   */
  skillContentHash(skillName: string): string {
    const name = skillName.trim();
    const skill = name ? this.findSkillByName(name) : null;
    if (!skill) return "missing";
    if (skill.filePath) {
      try {
        // extractCodeBlocks runs skill.content. Refresh that cache from disk
        // before hashing so the token covers the bytes the next execution runs.
        skill.content = fsSync.readFileSync(skill.filePath, "utf8");
      } catch {
        throw new Error("Cannot read skill bytes for human approval.");
      }
    }
    return crypto.createHash("sha256").update(skill.content).digest("hex");
  }

  /**
   * Load one visible skill by exact name for a factory handoff.
   * Fuzzy search is intentionally not used: a missing callee must not
   * be replaced by a nearby skill.
   */
  exactSkillInstructions(name: string): { status: "loaded" | "missing" | "hidden" | "quarantined"; name: string; path: string; text: string } {
    const normalized = name.trim().toLowerCase();
    if (!normalized) return { status: "missing", name, path: "", text: "" };
    const skill = Array.from(this.skillsCache.values())
      .filter(candidate => candidate.name.toLowerCase() === normalized)
      .sort((left, right) => this.compareSkillPrecedence(left, right))[0];
    if (!skill) return { status: "missing", name, path: "", text: "" };
    if (skillHostMode() !== "all" && skill.hostFitness === "claude-only") {
      return { status: "hidden", name: skill.name, path: skill.filePath, text: "" };
    }
    if (this.isQuarantined(skill)) return { status: "quarantined", name: skill.name, path: skill.filePath, text: "" };
    const subcatLine = skill.subcategory ? "\nSubcategory: " + skill.subcategory : "";
    const text = "Skill: " + skill.name + "\nCategory: " + skill.category + subcatLine
      + "\nDescription: " + skill.description + "\n\n"
      + truncatedSkillBody(skill.content, skillResourceUri(skill));
    return { status: "loaded", name: skill.name, path: skill.filePath, text };
  }

  /**
   * Read one skill file once and build the handoff from those bytes.
   * The returned hash is the digest of `text`'s source bytes, not a later
   * cache or disk read.
   */
  exactSkillInstructionSnapshot(name: string): { status: "loaded" | "missing" | "hidden" | "quarantined"; name: string; path: string; text: string; hash: string } {
    const normalized = name.trim().toLowerCase();
    if (!normalized) return { status: "missing", name, path: "", text: "", hash: "" };
    const skill = Array.from(this.skillsCache.values())
      .filter(candidate => candidate.name.toLowerCase() === normalized)
      .sort((left, right) => this.compareSkillPrecedence(left, right))[0];
    if (!skill) return { status: "missing", name, path: "", text: "", hash: "" };
    if (skillHostMode() !== "all" && skill.hostFitness === "claude-only") {
      return { status: "hidden", name: skill.name, path: skill.filePath, text: "", hash: "" };
    }
    if (this.isQuarantined(skill)) return { status: "quarantined", name: skill.name, path: skill.filePath, text: "", hash: "" };
    let bytes = skill.content;
    if (skill.filePath) {
      try {
        bytes = fsSync.readFileSync(skill.filePath, "utf8");
      } catch {
        return { status: "missing", name: skill.name, path: skill.filePath, text: "", hash: "" };
      }
    }
    const hash = crypto.createHash("sha256").update(bytes).digest("hex");
    const description = descriptionFromSkillBytes(bytes);
    const subcatLine = skill.subcategory ? "\nSubcategory: " + skill.subcategory : "";
    const text = "Skill: " + skill.name + "\nCategory: " + skill.category + subcatLine
      + "\nDescription: " + description + "\n\n"
      + truncatedSkillBody(bytes, skillResourceUri(skill));
    return { status: "loaded", name: skill.name, path: skill.filePath, text, hash };
  }

  findSkillByName(name: string): SkillMetadata | null {
    const normalizedName = name.toLowerCase();
    const mode = skillHostMode();
    // SL-05: do not Fuse-remap a claude-only query (artifacts_builder, etc.)
    // onto a portable sibling under self-host / core.
    if (mode !== "all" && isClaudeOnlyQueryName(name)) {
      return null;
    }

    const allow = (skill: SkillMetadata | null | undefined): SkillMetadata | null => {
      if (!skill) return null;
      // SL-05: claude-only skills are not operational under self-host/core —
      // name-path tools (help/execute/fetch) must not surface them.
      // Core still allows exact fetch of reference (WSHOBSON) skills by name.
      if (mode !== "all" && skill.hostFitness === "claude-only") return null;
      return skill;
    };

    // Exact composite key
    const byKeyRaw = this.skillsCache.get(normalizedName);
    if (byKeyRaw) {
      // Under self-host, claude-only exact hits are not found (do not fuzzy to peers)
      return allow(byKeyRaw);
    }

    // Exact bare-name match on full cache first so we can refuse claude-only
    // without fuse misrouting to a portable near-match (HIGH-R2-02).
    const exactMatches = Array.from(this.skillsCache.values())
      .filter(skill => skill.name.toLowerCase() === normalizedName)
      .sort((left, right) => this.compareSkillPrecedence(left, right));
    if (exactMatches.length) return allow(exactMatches[0]);

    // Fuzzy only when no exact name exists in the corpus at all.
    if (this.fuseIndex) {
      const matches = this.fuseIndex.search(normalizedName, { limit: 8 })
        .sort((left, right) => (left.score ?? 1) - (right.score ?? 1)
          || this.compareSkillPrecedence(left.item, right.item));
      for (const m of matches) {
        // Skip exact-name claude-only already handled; only accept visible skills
        if (m.item.name.toLowerCase() === normalizedName) continue;
        const ok = allow(m.item);
        if (ok) return ok;
      }
    }

    return null;
  }

  /**
   * Given a skill name that did not resolve, return up to `limit` closest
   * matches from the cache by Levenshtein distance. Addresses audit #282
   * item #10: ~256 errors/month where the user invoked a skill that does
   * not exist (pr-manager, session-wrap). Suggesting the closest real
   * name converts "Skill not found" from a dead end into a recoverable
   * typo.
   */
  suggestSimilarSkillNames(name: string, limit: number = 3): string[] {
    const query = (name || "").toLowerCase();
    if (!query) return [];
    // Generous threshold: up to 1 edit per 4 characters, minimum 2.
    const maxDistance = Math.max(2, Math.floor(query.length / 4));
    const scored: Array<{ name: string; distance: number }> = [];
    for (const skill of this.visibleSkills()) {
      const candidate = skill.name.toLowerCase();
      const d = SkillManager.levenshteinDistance(query, candidate);
      if (d <= maxDistance) {
        scored.push({ name: skill.name, distance: d });
      }
    }
    scored.sort((left, right) => left.distance - right.distance);
    const out: string[] = [];
    const seen = new Set<string>();
    for (const { name: n } of scored) {
      if (seen.has(n)) continue;
      seen.add(n);
      out.push(n);
      if (out.length >= limit) break;
    }
    return out;
  }

  /**
   * Build a "Skill not found: X" error message, appending "Did you mean Y?"
   * when there is a close match. Used by the three throw sites in this
   * module so the UX is uniform.
   */
  buildSkillNotFoundMessage(skillName: string): string {
    const base = "Skill not found: " + skillName;
    const suggestions = this.suggestSimilarSkillNames(skillName, 3);
    if (suggestions.length === 0) return base;
    if (suggestions.length === 1) {
      return `${base}. Did you mean "${suggestions[0]}"?`;
    }
    const quoted = suggestions.map(s => `"${s}"`).join(", ");
    return `${base}. Did you mean one of: ${quoted}?`;
  }

  /**
   * Classic iterative two-row Levenshtein. Kept static + private so it
   * cannot be used as a public API surface we'd later need to stabilize.
   */
  private static levenshteinDistance(a: string, b: string): number {
    if (a === b) return 0;
    if (a.length === 0) return b.length;
    if (b.length === 0) return a.length;
    const prev = new Array<number>(b.length + 1);
    const curr = new Array<number>(b.length + 1);
    for (let j = 0; j <= b.length; j++) prev[j] = j;
    for (let i = 1; i <= a.length; i++) {
      curr[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
        curr[j] = Math.min(
          curr[j - 1] + 1,
          prev[j] + 1,
          prev[j - 1] + cost
        );
      }
      for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
    }
    return curr[b.length];
  }

  validateDependencies(skillName: string): { valid: boolean; errors: string[] } {
    const skill = this.findSkillByName(skillName);
    if (!skill) return { valid: false, errors: [this.buildSkillNotFoundMessage(skillName)] };

    const errors: string[] = [];

    // Check requires
    if (skill.requires) {
      for (const dep of skill.requires) {
        const depSkill = this.findSkillByName(dep.name);
        if (!depSkill) {
          errors.push("Missing required skill: " + dep.name);
        } else if (dep.minVersion && depSkill.version) {
          if (!this.semverSatisfies(depSkill.version, dep.minVersion)) {
            errors.push(dep.name + " version " + depSkill.version + " < required " + dep.minVersion);
          }
        }
      }
    }

    // Check conflicts
    if (skill.conflicts) {
      for (const conflictName of skill.conflicts) {
        if (this.findSkillByName(conflictName)) {
          errors.push("Conflicts with installed skill: " + conflictName);
        }
      }
    }

    return { valid: errors.length === 0, errors };
  }

  private semverSatisfies(actual: string, minimum: string): boolean {
    const parse = (v: string) => v.split(".").map(Number);
    const a = parse(actual);
    const m = parse(minimum);
    for (let i = 0; i < 3; i++) {
      if ((a[i] || 0) > (m[i] || 0)) return true;
      if ((a[i] || 0) < (m[i] || 0)) return false;
    }
    return true; // equal
  }

  resolveWorkflowText(objective: string): string {
    if (!this.fuseIndex) return "Skills not loaded. Call loadSkills() first.";

    const results = this.searchSkills(objective, this.skillsCache.size).filter(match => !this.isQuarantined(match.skill)).slice(0, 3);
    if (results.length === 0) {
      return "No specific workflows found for '" + objective + "'. Proceed using your general knowledge.";
    }

    return results.map(r => {
      const subcatLabel = r.skill.subcategory ? " > " + r.skill.subcategory : "";
      const whyMatched = r.reasons.length > 0
        ? "Why matched: " + r.reasons.join("; ")
        : "Why matched: description/content similarity";
      return "--- WORKFLOW: " + r.skill.name + " [" + r.skill.category + subcatLabel + "] ---\nDescription: " + r.skill.description + "\n" + whyMatched + "\n\n" + truncatedSkillBody(r.skill.content, skillResourceUri(r.skill));
    }).join("\n\n");
  }

  getSkillHelpText(name: string, offset?: number): string {
    const skill = this.findSkillByName(name);
    if (!skill) {
      return "Could not find a skill named '" + name + "'.";
    }

    const subcatLine = skill.subcategory ? "\nSubcategory: " + skill.subcategory : "";
    const versionLine = skill.version ? "\nVersion: " + skill.version : "";
    const requiresLine = skill.requires && skill.requires.length > 0
      ? "\nRequires: " + skill.requires.map(r => r.name + (r.minVersion ? " >= " + r.minVersion : "")).join(", ")
      : "";
    const conflictsLine = skill.conflicts && skill.conflicts.length > 0
      ? "\nConflicts: " + skill.conflicts.join(", ")
      : "";
    return "Skill: " + skill.name + "\nCategory: " + skill.category + subcatLine + versionLine + "\nDescription: " + skill.description + requiresLine + conflictsLine + "\n\n" + truncatedSkillBody(skill.content, skillResourceUri(skill), offset);
  }

  getResources(): Resource[] {
      // SL-05: same visibility filter as search/stats (do not advertise
      // claude-only skills as resources under self-host mode).
      return Array.from(this.visibleSkills()).map(skill => {
        return {
          uri: skillResourceUri(skill),
          name: "Skill: " + skill.name,
          mimeType: "text/markdown",
          description: skill.description
        };
      });
  }

  readResource(uriStr: string) {
      // Exact reverse of getResources(). Pathname matching treated
      // skill://CAT/SUB/name as the skill name "sub/name" and failed.
      const wanted = String(uriStr || "").trim().toLowerCase();
      const skill = Array.from(this.visibleSkills()).find(
        (s) => skillResourceUri(s).toLowerCase() === wanted
      );

      if (!skill) {
        const leaf = wanted.split("/").filter(Boolean).pop() || wanted;
        throw new McpError(ErrorCode.InvalidParams, this.buildSkillNotFoundMessage(leaf));
      }

      return {
        contents: [{
          uri: uriStr,
          mimeType: "text/markdown",
          text: skill.content
        }]
      };
  }
}
// @AI:NAV[END:class-skillmanager]
