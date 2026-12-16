import path from "node:path";
import { profileIds, scopedCatalog } from "./traits/profiles";
import { LOOP_ARGUMENTS, loopOperation } from "./traits/loops";
import { randomUUID } from "node:crypto";
import type { Tool, CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { TraitCallerContext, TraitOriginKind, TraitScope, TraitSelectionRecord } from "./traits/contracts";
import { loadCatalog, exclusion, coreText, contextText, CONTEXT_HEADER, type CatalogTrait, type TraitCatalog } from "./traits/catalog";
import { admission, currentAdmission, TraitState, type Admission } from "./traits/state";
import { canonical, compareStrings, hash, object, text, identifier, integer, strings, parseScope, parseProvenance, sha, uuid } from "./traits/validation";

type Finding = { trait_id: string; summary: string; evidence_refs: string[] };
type Assessment = { version: 1; id: string; owner: string; selection_id: string; round: number;
  verdict: "satisfactory" | "needs-work" | "inconclusive"; effective_verdict: "satisfactory" | "needs-work" | "inconclusive";
  findings: Finding[]; evidence_refs: string[]; finding_hashes: string[]; stop: boolean; stop_reason: string;
  trait_set_sha256: string; catalog_sha256: string; context_sha256: string; recorded_at: string;
  reported_tokens: number | null; observed_tokens: number | null; observed_tokens_verified: false;
  token_provenance: "caller-reported-not-runtime-verified"; evidence_verification: "caller-reported-not-runtime-verified";
  bhk_event_kind: "advisory-review"; official_review_receipt: false; quality: "not-assessed"; approval: "not-granted" };
const ORIGINS: TraitOriginKind[] = ["skill", "persona", "hook", "request", "workflow"];
const ESTIMATE = "utf16-code-units/4-not-provider-usage" as const;
const PERMITTED: Record<string, string[]> = {
  ...LOOP_ARGUMENTS,
  profiles: ["operation", "profile_ids", "scope"],
  status: ["operation"], list: ["operation", "scope", "page_offset", "page_limit", "profile_ids"], get: ["operation", "trait_id", "selection_id", "profile_ids", "scope"],
  select: ["operation", "selection_id", "trait_ids", "scope", "origin_kind", "origin_ref", "reasons", "profile_ids", "expected_catalog_sha256"],
  inspection_plan: ["operation", "selection_id"], record_assessment: ["operation", "selection_id", "assessment"],
  usage: ["operation", "selection_id", "page_offset", "page_limit"],
};
function timestamp(value: unknown): string {
  const result = text(value, 32);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(result) || new Date(result).toISOString() !== result) throw new Error("Invalid trait record timestamp");
  return result;
}
function origin(kind: unknown): TraitOriginKind {
  if (!ORIGINS.includes(kind as TraitOriginKind)) throw new Error("Invalid trait origin kind");
  return kind as TraitOriginKind;
}
function boundIds(catalog: TraitCatalog, kind: TraitOriginKind, ref: string, scope: TraitScope, admitted: Admission): string[] | undefined {
  const facet = kind === "skill" ? "skill" : kind === "persona" ? "persona" : kind === "hook" ? "hook" : undefined;
  if (facet && scope[facet] !== undefined && scope[facet] !== ref) throw new Error("Invalid trait origin scope mismatch");
  if (kind === "skill" || kind === "persona") {
    const bindings = kind === "skill" ? catalog.bindings.skills : catalog.bindings.personas;
    if (!Object.hasOwn(bindings, ref)) throw new Error("Trait origin has no opt-in binding");
    return bindings[ref];
  }
  if (kind === "hook") {
    if (!Object.hasOwn(catalog.bindings.hooks, ref) || !admitted.enabledHooks.includes(ref)) throw new Error("Trait hook recipe is disabled by trusted configuration");
    return catalog.bindings.hooks[ref].traits;
  }
  return undefined;
}
function noConflicts(entries: CatalogTrait[]): void {
  const selected = new Set(entries.map(entry => entry.definition.id));
  for (const entry of entries) if (entry.definition.conflicts_with.some(id => selected.has(id))) throw new Error("Trait selection contains conflicting traits");
}
function page<T>(items: T[], args: Record<string, unknown>): { items: T[]; total: number; offset: number; next_offset: number; complete: boolean } {
  const offset = integer(args.page_offset ?? 0, 0, 1000000), limit = integer(args.page_limit ?? 10, 1, 20);
  if (offset > items.length) throw new Error("Invalid trait page offset");
  const selected: T[] = []; let bytes = 0;
  for (const item of items.slice(offset, offset + limit)) {
    const size = Buffer.byteLength(canonical(item));
    if (bytes + size > 262144) break;
    selected.push(item); bytes += size;
  }
  if (!selected.length && offset < items.length) throw new Error("Invalid trait page record size");
  return { items: selected, total: items.length, offset, next_offset: offset + selected.length, complete: offset + selected.length === items.length };
}
function findingHash(finding: Finding): string { return hash(canonical({ trait_id: finding.trait_id, summary: finding.summary.trim().toLowerCase().replace(/\s+/g, " ") })); }

/** On-demand advisory context. This manager never invokes a model, hook, worker or approval API. */
export class TraitManager {
  private readonly catalogRoot: string;
  constructor(options: { catalogRoot?: string } = {}) {
    this.catalogRoot = options.catalogRoot ?? path.resolve(__dirname, "../TRAITS");
    if (!path.isAbsolute(this.catalogRoot)) throw new Error("Invalid absolute trait catalog root");
  }
  getTools(): Tool[] {
    return [{ name: "traits", title: "Native advisory traits", description: "Inspect and explicitly select bounded advisory trait context. Never changes native roles, panel depth, existing gates or permissions; private records require a trusted owner.",
      inputSchema: { type: "object", properties: {
        operation: { type: "string", enum: Object.keys(PERMITTED) }, trait_id: { type: "string" }, selection_id: { type: "string" },
        expected_catalog_sha256: { type: "string" },
        profile_ids: { type: "array", items: { type: "string" }, maxItems: 4 },
        plan_id: { type: "string" }, decision: { type: "object" }, revision: { type: "object" }, evaluation: { type: "object" },
        harness: { type: "string", enum: ["omp", "codex", "claude", "grok"] }, native_profile: { type: "string" },
        task_brief: { type: "string" }, assessment_ids: { type: "array", items: { type: "string" }, maxItems: 2 }, alternative: { type: "integer", minimum: 0, maximum: 1 },
        signals: { type: "array", items: { type: "string" } }, candidate_ids: { type: "array", items: { type: "string" } },
        trait_ids: { type: "array", items: { type: "string" }, maxItems: 64 }, scope: { type: "object", properties: Object.fromEntries(["work_style", "phase", "artifact_type", "language", "skill", "persona", "hook", "workspace_id", "work_id", "source_version"].map(key => [key, { type: "string" }])), additionalProperties: false },
        origin_kind: { type: "string", enum: ORIGINS }, origin_ref: { type: "string" }, reasons: { type: "object", additionalProperties: { type: "string" } },
        page_offset: { type: "integer", minimum: 0 }, page_limit: { type: "integer", minimum: 1, maximum: 20 },
        assessment: { type: "object", properties: { round: { type: "integer", minimum: 1, maximum: 2 },
          verdict: { type: "string", enum: ["satisfactory", "needs-work", "inconclusive"] }, evidence_refs: { type: "array", items: { type: "string" }, maxItems: 16 },
          findings: { type: "array", maxItems: 32, items: { type: "object", properties: { trait_id: { type: "string" }, summary: { type: "string" }, evidence_refs: { type: "array", items: { type: "string" }, maxItems: 16 } }, required: ["trait_id", "summary", "evidence_refs"], additionalProperties: false } },
          reported_tokens: { type: "integer", minimum: 0 }, observed_tokens: { type: "integer", minimum: 0 } }, required: ["round", "verdict", "findings"], additionalProperties: false },
      }, required: ["operation"], additionalProperties: false },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } }];
  }
  isTraitTool(name: string): boolean { return name === "traits"; }
  async handleToolCall(args: Record<string, unknown>, context: TraitCallerContext): Promise<CallToolResult> {
    try {
      const result = await this.execute(args, context);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    } catch (error: any) {
      const message = typeof error?.message === "string" && /^(Invalid trait|Invalid absolute trait|Trait )/.test(error.message)
        ? error.message : "Trait catalog or private state unavailable; inspect operator diagnostics";
      console.error("[EVOKORE Traits] operation failed", typeof error?.code === "string" ? error.code : "TRAITS_ERROR");
      return { isError: true, content: [{ type: "text", text: JSON.stringify({ error: message }) }] };
    }
  }
  async getSelection(id: string, context: TraitCallerContext, expected: { work_id?: string; source_version?: string; workspace_id?: string } = {}): Promise<TraitSelectionRecord> {
    uuid(id); object(expected, ["work_id", "source_version", "workspace_id"], []);
    if (expected.workspace_id !== undefined) identifier(expected.workspace_id);
    if (expected.work_id !== undefined) uuid(expected.work_id);
    if (expected.source_version !== undefined) sha(expected.source_version);
    const admitted = admission(context), state = new TraitState(admitted.owner);
    if (!state.verify(false)) throw new Error("Trait private record not found");
    const stored = state.read("selection", id), catalog = this.currentCatalog(stored.profile_ids, parseScope(stored.scope), admitted), result = this.selection(stored, catalog, admitted);
    if ((expected.work_id !== undefined && result.scope.work_id !== expected.work_id)
      || (expected.source_version !== undefined && result.scope.source_version !== expected.source_version)
      || (expected.workspace_id !== undefined && result.scope.workspace_id !== undefined && result.scope.workspace_id !== expected.workspace_id)) throw new Error("Trait selection scope does not match current work source");
    currentAdmission(admitted);
    return result;
  }
  /** Historical shape/integrity validation is independent of present catalog availability. */
  private snapshot(value: unknown, owner: string): TraitSelectionRecord {
    const required = ["version", "id", "owner", "scope", "origin_kind", "origin_ref", "selected", "excluded", "trait_set_sha256", "catalog_sha256", "context_text", "context_sha256", "context_bytes", "estimated_tokens", "estimate_method", "recorded_at"];
    const record = object(value, [...required, "profile_ids"], required);
    if (record.profile_ids !== undefined) profileIds(record.profile_ids);
    uuid(record.id); timestamp(record.recorded_at); parseScope(record.scope); origin(record.origin_kind); text(record.origin_ref, 1024);
    for (const key of ["trait_set_sha256", "catalog_sha256", "context_sha256"]) sha(record[key]);
    if (record.version !== 1 || record.owner !== owner || record.estimate_method !== ESTIMATE || typeof record.context_text !== "string"
      || record.context_text.length > 65536 || Buffer.from(record.context_text).toString("utf8") !== record.context_text
      || !Array.isArray(record.selected) || record.selected.length > 32 || !Array.isArray(record.excluded) || record.selected.length + record.excluded.length > 64)
      throw new Error("Invalid trait selection record schema");
    const ids = new Set<string>();
    for (const item of record.selected) {
      const entry = object(item, ["id", "sha256", "reason", "provenance"]), id = identifier(entry.id);
      if (ids.has(id)) throw new Error("Invalid duplicate retained trait identity");
      sha(entry.sha256); text(entry.reason, 512); parseProvenance(entry.provenance); ids.add(id);
    }
    for (const item of record.excluded) {
      const entry = object(item, ["id", "reason"]), id = identifier(entry.id);
      if (ids.has(id)) throw new Error("Invalid duplicate retained trait exclusion");
      text(entry.reason, 512); ids.add(id);
    }
    integer(record.context_bytes, 0, 65536); integer(record.estimated_tokens, 0, 65536);
    if (record.context_sha256 !== hash(record.context_text) || record.context_bytes !== Buffer.byteLength(record.context_text)
      || record.estimated_tokens !== Math.ceil(record.context_text.length / 4) || record.trait_set_sha256 !== hash(canonical(record.selected)))
      throw new Error("Invalid trait retained context identity");
    return record as TraitSelectionRecord;
  }
  private selection(value: unknown, catalog: TraitCatalog, admitted: Admission): TraitSelectionRecord {
    const record = this.snapshot(value, admitted.owner);
    if (record.version !== 1 || record.owner !== admitted.owner || record.catalog_sha256 !== catalog.sha256 || record.estimate_method !== ESTIMATE) throw new Error("Trait selection identity or catalog is stale");
    const scope = parseScope(record.scope), kind = origin(record.origin_kind), ref = text(record.origin_ref, 1024), allowed = boundIds(catalog, kind, ref, scope, admitted);
    if (!Array.isArray(record.selected) || record.selected.length > catalog.policy.selection.max_traits || !Array.isArray(record.excluded) || record.excluded.length > 64) throw new Error("Invalid trait selection entries");
    const ids = new Set<string>(), selected: CatalogTrait[] = [];
    for (const item of record.selected) {
      const retained = object(item, ["id", "sha256", "reason", "provenance"]), id = identifier(retained.id), current = catalog.traits.get(id);
      if (ids.has(id) || !current || (allowed && !allowed.includes(id)) || retained.sha256 !== current.sha256
        || canonical(retained.provenance) !== canonical(current.definition.provenance) || exclusion(current.definition, scope)) throw new Error("Trait selection content or scope is stale");
      text(retained.reason, 512); ids.add(id); selected.push(current);
    }
    for (const item of record.excluded) {
      const retained = object(item, ["id", "reason"]), id = identifier(retained.id), current = catalog.traits.get(id);
      if (ids.has(id) || !current || (allowed && !allowed.includes(id)) || exclusion(current.definition, scope) !== retained.reason) throw new Error("Invalid trait excluded identity or reason");
      text(retained.reason, 512); ids.add(id);
    }
    noConflicts(selected);
    const emitted = contextText(selected);
    if (record.trait_set_sha256 !== hash(canonical(record.selected)) || record.context_text !== emitted || record.context_sha256 !== hash(emitted)
      || record.context_bytes !== Buffer.byteLength(emitted) || record.context_bytes > catalog.policy.selection.max_context_bytes
      || record.estimated_tokens !== Math.ceil(emitted.length / 4)) throw new Error("Invalid trait retained context identity");
    return record as TraitSelectionRecord;
  }
  private async execute(args: Record<string, unknown>, context: TraitCallerContext, allowEmptySelection = false): Promise<Record<string, any>> {
    if (!args || typeof args !== "object" || Array.isArray(args) || Buffer.byteLength(canonical(args)) > 131072) throw new Error("Invalid trait request");
    const operation = args.operation;
    if (typeof operation !== "string" || !Object.hasOwn(PERMITTED, operation)) throw new Error("Trait unsupported operation");
    object(args, PERMITTED[operation], ["operation"]);
    if (Object.hasOwn(LOOP_ARGUMENTS, operation)) return loopOperation(args, context, { catalog: (ids, scope, admitted) => this.currentCatalog(ids, scope, admitted), selection: (id) => this.getSelection(id, context), select: (input) => this.execute(input, context, true) });
    if (operation === "profiles") { const admitted = admission(context); const catalog = this.currentCatalog(args.profile_ids, parseScope(args.scope), admitted); return { profiles: catalog.profiles ?? [], catalog_sha256: catalog.sha256, automatic: false, launches_models: false }; }
    let catalog: any = loadCatalog(this.catalogRoot);
    if (["select", "list", "get"].includes(operation) && args.profile_ids !== undefined) catalog = this.currentCatalog(args.profile_ids, parseScope(args.scope ?? {}), admission(context));
    if (operation === "status") return { catalog_sha256: catalog.sha256, available_traits: catalog.traits.size, automatic_selection: false,
      policy: catalog.policy, profiles: "explicit-owner-workspace-registered-roots", loops: "explicit-plans-and-proposals; no automatic inference or promotion", setup: ["Explicitly register owner/workspace-scoped profile roots in trusted configuration; reference their IDs per task.", "selection_plan resolves rules first; unresolved signals produce one native-role proposal packet. Configure actual native roles/models before dispatch.", "improvement_plan/propose_revision/record_evaluation retain advisory candidates; normal separately authorized review is required to promote."], hook_recipes: "disabled-unless-separately-enabled-in-trusted-operator-configuration",
      activation: "explicit-selection-only", state_creation: "none", inference: "none", native_roles: "host-authoritative",
      panel_depth: "preserved", quality: "not-assessed", approval: "not-granted", official_review_receipt: false };
    if (operation === "list") {
      const scope = args.scope === undefined ? undefined : parseScope(args.scope);
      const entries = [...catalog.traits.values()].sort((a, b) => compareStrings(a.definition.id, b.definition.id)).map(entry => ({ id: entry.definition.id,
        version: entry.definition.version, name: entry.definition.name, work_style: entry.definition.work_style, sha256: entry.sha256,
        applicability: scope ? exclusion(entry.definition, scope) ?? "scope-compatible-subject-to-complete-conditions-and-exceptions" : "not-assessed-without-scope" }));
      return { catalog_sha256: catalog.sha256, ...page(entries, args), selected: false };
    }
    if (operation === "get" && args.trait_id !== undefined) {
      if (args.selection_id !== undefined) throw new Error("Invalid trait get identity combination");
      const entry = catalog.traits.get(identifier(args.trait_id));
      if (!entry) throw new Error("Trait definition not found");
      return { trait: entry.definition, identity: { path: entry.path, sha256: entry.sha256, catalog_sha256: catalog.sha256 }, body_included: false, selected: false };
    }
    if (operation === "get") return { selection: await this.getSelection(uuid(args.selection_id), context), quality: "not-assessed", approval: "not-granted" };
    const admitted = admission(context), state = new TraitState(admitted.owner);
    if (operation === "select") return this.select(args, catalog, admitted, state, allowEmptySelection);
    if (operation === "usage") {
      if (args.selection_id !== undefined) uuid(args.selection_id);
      if (!state.verify(false)) return { ...page([], args), token_usage: "no-provider-observations", savings: "not-claimed" };
      const records = state.ids("usage").map(id => this.usageRecord(state.read("usage", id), admitted.owner, state));
      const filtered = records.filter(record => args.selection_id === undefined || record.selection_id === args.selection_id).sort((a, b) => compareStrings(a.recorded_at, b.recorded_at) || compareStrings(a.id, b.id));
      currentAdmission(admitted);
      return { ...page(filtered, args), token_usage: "heuristic-and-caller-reports-separated", savings: "not-claimed" };
    }
    const selection = await this.getSelection(uuid(args.selection_id), context);
    catalog = this.currentCatalog(selection.profile_ids, selection.scope, admitted);
    if (selection.owner !== admitted.owner || selection.catalog_sha256 !== catalog.sha256) throw new Error("Trait selection admission or catalog changed; retry");
    currentAdmission(admitted);
    if (operation === "inspection_plan") {
      const assessments = this.assessments(state, selection, catalog);
      currentAdmission(admitted);
      const prior = assessments.at(-1), stopped = !selection.selected.length || prior?.stop === true || assessments.length >= catalog.policy.inspection.max_rounds;
      return { selection_id: selection.id, catalog_sha256: catalog.sha256, trait_set_sha256: selection.trait_set_sha256,
        state: stopped ? "stopped" : "proposed", should_stop: stopped, stop_reason: !selection.selected.length ? "no-selected-traits" : prior?.stop_reason || (stopped ? "round-limit" : null),
        next_round: stopped ? null : assessments.length + 1, max_rounds: catalog.policy.inspection.max_rounds,
        max_delegates: catalog.policy.inspection.max_delegates, evaluation_role: catalog.policy.inspection.evaluation_role,
        instructions: ["Use the existing native role and its complete reasoning/persona instructions; preserve panel depth.",
          "Inspect only the bound source and complete selected trait requirements, conditions and exceptions.",
          "Record concrete evidence references. Stop repeated findings, missing evidence or the round/delegate limit; park unresolved work.",
          "An inconclusive result remains inconclusive. Advisory assessments never grant approval or official BHK review receipts."],
        launches_workers: false, launches_models: false, automatic: false, bhk_event_kind: "advisory-review", official_review_receipt: false,
        quality: "not-assessed", approval: "not-granted", permissions: "unchanged" };
    }
    if (operation === "record_assessment") {
      return state.locked(admitted, () => {
        const currentCatalog = this.currentCatalog(selection.profile_ids, selection.scope, admitted);
        const currentSelection = this.selection(state.read("selection", selection.id), currentCatalog, admitted);
        const prior = this.assessments(state, currentSelection, currentCatalog);
        const assessment = this.newAssessment(args.assessment, currentSelection, currentCatalog, prior);
        const usage = this.newUsage(currentSelection, currentCatalog, "assessment", assessment);
        const result = { assessment, usage_id: usage.id, official_review_receipt: false, quality: "not-assessed", approval: "not-granted" };
        usage.emitted_result_json_bytes = Buffer.byteLength(JSON.stringify(result));
        state.write("assessment", assessment); state.write("usage", usage);
        return result;
      });
    }
    throw new Error("Trait unsupported operation");
  }
  async getLoopPlan(id: string, context: TraitCallerContext, expected: { work_id: string; source_version: string; workspace_id: string }): Promise<any> {
    const result = await loopOperation({ operation: "loop_get", plan_id: uuid(id) }, context, { catalog: (ids, scope, admitted) => this.currentCatalog(ids, scope, admitted), selection: (selection) => this.getSelection(selection, context), select: (input) => this.execute(input, context, true) });
    if (result.freshness !== "current") throw new Error("Trait loop binding is stale");
    const plan = { ...result.plan, status: result.decision || result.revision || result.evaluation ? "closed-proposal-recorded" : result.plan.status };
    if (plan.scope.work_id !== expected.work_id || plan.scope.source_version !== expected.source_version || plan.scope.workspace_id !== expected.workspace_id) throw new Error("Trait loop does not match work source/workspace");
    return plan;
  }
  async withLoopPlan<T>(id: string, context: TraitCallerContext, expected: { work_id: string; source_version: string; workspace_id: string }, run: (plan: any) => Promise<T>): Promise<T> {
    const admitted = admission(context), state = new TraitState(admitted.owner);
    uuid(id); if (!state.verify(false)) throw new Error("Trait loop plan not found");
    return state.locked(admitted, async () => {
      const plan = await this.getLoopPlan(id, context, expected);
      if (plan.status !== "proposal-required") throw new Error("Trait loop inference admission is closed");
      currentAdmission(admitted);
      return run(plan); // Hold trait lock through the factory durable claim and fork boundary.
    });
  }
  private currentCatalog(ids: unknown, scope: TraitScope, admitted: Admission): any {
    return scopedCatalog(loadCatalog(this.catalogRoot), profileIds(ids), scope, admitted);
  }
  private async select(args: Record<string, unknown>, catalog: TraitCatalog, admitted: Admission, state: TraitState, allowEmptySelection = false): Promise<Record<string, any>> {
    if (args.expected_catalog_sha256 !== undefined && sha(args.expected_catalog_sha256) !== catalog.sha256) throw new Error("Trait requested catalog is stale");
    const scope = parseScope(args.scope ?? {}), kind = origin(args.origin_kind), ref = text(args.origin_ref, 1024);
    const bound = boundIds(catalog, kind, ref, scope, admitted);
    let candidates: string[];
    if (args.trait_ids !== undefined) candidates = strings(args.trait_ids, 64, 96, !allowEmptySelection).map(identifier);
    else if (bound) candidates = [...bound];
    else if ((catalog as any).profile_candidates?.length || args.profile_ids !== undefined) candidates = [...((catalog as any).profile_candidates ?? [])];
    else if (scope.work_style && Object.hasOwn(catalog.bindings.work_styles, scope.work_style)) candidates = [...catalog.bindings.work_styles[scope.work_style]];
    else throw new Error("Trait selection requires explicit trait IDs or an opt-in scoped binding");
    if (candidates.length > 64 || new Set(candidates).size !== candidates.length) throw new Error("Invalid duplicate or oversized trait selection");
    if (bound && candidates.some(id => !bound.includes(id))) throw new Error("Trait selection exceeds opt-in origin binding");
    const reasons = args.reasons === undefined ? {} : object(args.reasons, candidates, []);
    for (const value of Object.values(reasons)) text(value, 512);
    const selected: TraitSelectionRecord["selected"] = [], excluded: TraitSelectionRecord["excluded"] = [], entries: CatalogTrait[] = [];
    for (const id of candidates) {
      const entry = catalog.traits.get(id);
      if (!entry) throw new Error("Trait selection references an unknown trait");
      const reason = exclusion(entry.definition, scope);
      if (reason) { excluded.push({ id, reason }); continue; }
      entries.push(entry); selected.push({ id, sha256: entry.sha256, reason: Object.hasOwn(reasons, id) ? reasons[id] : "Explicit " + kind + " opt-in; supplied scope matches; retain complete conditions and exceptions.", provenance: entry.definition.provenance });
    }
    noConflicts(entries);
    if (selected.length > catalog.policy.selection.max_traits) throw new Error("Trait selection exceeds configured trait-count limit; choose a smaller explicit set");
    const emitted = contextText(entries), bytes = Buffer.byteLength(emitted);
    if (bytes > catalog.policy.selection.max_context_bytes) throw new Error("Trait selection exceeds context-byte limit; requirements and exceptions were not truncated");
    const selection: TraitSelectionRecord = { version: 1, id: args.selection_id === undefined ? randomUUID() : uuid(args.selection_id),
      owner: admitted.owner, scope, origin_kind: kind, origin_ref: ref, ...(args.profile_ids !== undefined ? { profile_ids: profileIds(args.profile_ids) } : {}), selected, excluded,
      trait_set_sha256: hash(canonical(selected)), catalog_sha256: catalog.sha256, context_text: emitted, context_sha256: hash(emitted),
      context_bytes: bytes, estimated_tokens: Math.ceil(emitted.length / 4), estimate_method: ESTIMATE, recorded_at: new Date().toISOString() };
    const usage = this.newUsage(selection, catalog, "selection");
    const result = { selection, usage_id: usage.id, quality: "not-assessed", approval: "not-granted", official_review_receipt: false };
    usage.emitted_result_json_bytes = Buffer.byteLength(JSON.stringify(result));
    // Validate complete records before entering a state-creating path.
    if (Buffer.byteLength(canonical(selection)) > 262143 || Buffer.byteLength(canonical(usage)) > 262143) throw new Error("Invalid trait retained record size");
    return state.locked(admitted, () => {
      const live = this.currentCatalog(selection.profile_ids, selection.scope, admitted);
      this.selection(selection, live, admitted);
      state.write("selection", selection); state.write("usage", usage);
      return result;
    });
  }
  private newUsage(selection: TraitSelectionRecord, catalog: TraitCatalog, kind: "selection" | "assessment", assessment?: Assessment): Record<string, any> {
    const entries = selection.selected.map(item => catalog.traits.get(item.id)!);
    const coreBytes = Buffer.byteLength(coreText(entries));
    return { version: 1, id: randomUUID(), owner: selection.owner, selection_id: selection.id, kind, assessment_id: assessment?.id ?? null,
      origin_kind: selection.origin_kind, origin_ref: selection.origin_ref, scope: selection.scope,
      selected: selection.selected.map(({ id, sha256, reason }) => ({ id, sha256, reason })), excluded: selection.excluded,
      trait_set_sha256: selection.trait_set_sha256, catalog_sha256: selection.catalog_sha256, context_sha256: selection.context_sha256,
      selected_core_context_bytes: coreBytes, emitted_context_bytes: selection.context_bytes, context_wrapper_bytes: selection.context_bytes - coreBytes,
      emitted_context_utf16_code_units: selection.context_text.length, estimated_tokens: selection.estimated_tokens, estimate_method: ESTIMATE,
      byte_metric_provenance: "server-observed-exact-utf8-context-bytes", emitted_result_json_bytes: 0,
      result_byte_metric_scope: "tool-result-content-text-json-excludes-mcp-envelope", estimate_scope: "context_text-only", reported_tokens: assessment?.reported_tokens ?? null,
      observed_tokens: assessment?.observed_tokens ?? null, observed_tokens_verified: false,
      token_provenance: "caller-reported-not-runtime-verified", savings: "not-claimed", recorded_at: new Date().toISOString() };
  }
  private usageRecord(value: unknown, owner: string, state: TraitState): Record<string, any> {
    const record = object(value, ["version", "id", "owner", "selection_id", "kind", "assessment_id", "origin_kind", "origin_ref", "scope", "selected", "excluded", "trait_set_sha256", "catalog_sha256", "context_sha256",
      "selected_core_context_bytes", "emitted_context_bytes", "context_wrapper_bytes", "emitted_context_utf16_code_units", "estimated_tokens", "estimate_method", "byte_metric_provenance", "emitted_result_json_bytes", "result_byte_metric_scope", "estimate_scope", "reported_tokens", "observed_tokens", "observed_tokens_verified", "token_provenance", "savings", "recorded_at"]);
    uuid(record.id); uuid(record.selection_id); parseScope(record.scope); origin(record.origin_kind); text(record.origin_ref, 1024); timestamp(record.recorded_at);
    for (const name of ["trait_set_sha256", "catalog_sha256", "context_sha256"]) sha(record[name]);
    if (record.version !== 1 || record.owner !== owner || !["selection", "assessment"].includes(record.kind)
      || (record.kind === "selection" ? record.assessment_id !== null : !uuid(record.assessment_id))
      || record.estimate_method !== ESTIMATE || record.byte_metric_provenance !== "server-observed-exact-utf8-context-bytes"
      || record.result_byte_metric_scope !== "tool-result-content-text-json-excludes-mcp-envelope" || record.estimate_scope !== "context_text-only"
      || record.observed_tokens_verified !== false || record.token_provenance !== "caller-reported-not-runtime-verified" || record.savings !== "not-claimed") throw new Error("Invalid trait usage identity or provenance");
    for (const name of ["selected_core_context_bytes", "emitted_context_bytes", "context_wrapper_bytes", "emitted_context_utf16_code_units", "estimated_tokens"]) integer(record[name], 0, 65536);
    if (record.selected_core_context_bytes + record.context_wrapper_bytes !== record.emitted_context_bytes
      || record.estimated_tokens !== Math.ceil(record.emitted_context_utf16_code_units / 4)) throw new Error("Invalid trait usage metric identity");
    for (const name of ["reported_tokens", "observed_tokens"]) if (record[name] !== null) integer(record[name], 0, Number.MAX_SAFE_INTEGER);
    if (!Array.isArray(record.selected) || record.selected.length > 32 || !Array.isArray(record.excluded) || record.excluded.length > 64) throw new Error("Invalid trait usage entries");
    integer(record.emitted_result_json_bytes, 1, 262144);
    const ids = new Set<string>();
    for (const item of record.selected) {
      const entry = object(item, ["id", "sha256", "reason"]), id = identifier(entry.id);
      if (ids.has(id)) throw new Error("Invalid duplicate trait usage entry");
      sha(entry.sha256); text(entry.reason, 512); ids.add(id);
    }
    for (const item of record.excluded) {
      const entry = object(item, ["id", "reason"]), id = identifier(entry.id);
      if (ids.has(id)) throw new Error("Invalid duplicate trait usage exclusion");
      text(entry.reason, 512); ids.add(id);
    }
    const retained = this.snapshot(state.read("selection", record.selection_id), owner);
    const emitted = retained.context_text;
    if (retained.owner !== owner || retained.context_sha256 !== hash(emitted) || retained.context_bytes !== Buffer.byteLength(emitted)
      || retained.trait_set_sha256 !== hash(canonical(retained.selected))
      || record.trait_set_sha256 !== retained.trait_set_sha256 || record.catalog_sha256 !== retained.catalog_sha256
      || record.context_sha256 !== retained.context_sha256 || record.emitted_context_bytes !== retained.context_bytes
      || record.emitted_context_utf16_code_units !== emitted.length || record.origin_kind !== retained.origin_kind
      || record.origin_ref !== retained.origin_ref || canonical(record.scope) !== canonical(retained.scope)
      || canonical(record.selected) !== canonical(retained.selected.map(({ id, sha256, reason }: any) => ({ id, sha256, reason })))
      || canonical(record.excluded) !== canonical(retained.excluded)) throw new Error("Invalid trait usage selection binding");
    const wrapper = retained.selected.length ? CONTEXT_HEADER : "";
    if (!retained.selected.length && emitted !== "") throw new Error("Invalid trait empty selection context");
    if (!emitted.startsWith(wrapper) || record.context_wrapper_bytes !== Buffer.byteLength(wrapper)
      || record.selected_core_context_bytes !== Buffer.byteLength(emitted.slice(wrapper.length))) throw new Error("Invalid trait usage context comparison");
    if (record.kind === "selection") {
      if (record.reported_tokens !== null || record.observed_tokens !== null) throw new Error("Invalid trait usage token origin");
      const payload = { selection: retained, usage_id: record.id, quality: "not-assessed", approval: "not-granted", official_review_receipt: false };
      if (Buffer.byteLength(JSON.stringify(payload)) !== record.emitted_result_json_bytes) throw new Error("Invalid trait usage emitted result identity");
    } else {
      const assessment = state.read("assessment", record.assessment_id);
      if (assessment.selection_id !== record.selection_id || assessment.reported_tokens !== record.reported_tokens
        || assessment.observed_tokens !== record.observed_tokens || assessment.observed_tokens_verified !== false
        || assessment.context_sha256 !== record.context_sha256 || assessment.trait_set_sha256 !== record.trait_set_sha256
        || assessment.catalog_sha256 !== record.catalog_sha256) throw new Error("Invalid trait usage assessment binding");
      const payload = { assessment, usage_id: record.id, official_review_receipt: false, quality: "not-assessed", approval: "not-granted" };
      if (Buffer.byteLength(JSON.stringify(payload)) !== record.emitted_result_json_bytes) throw new Error("Invalid trait usage emitted result identity");
    }
    return record;
  }
  private newAssessment(value: unknown, selection: TraitSelectionRecord, catalog: TraitCatalog, prior: Assessment[]): Assessment {
    const input = object(value, ["round", "verdict", "findings", "evidence_refs", "reported_tokens", "observed_tokens"], ["round", "verdict", "findings"]);
    if (!selection.selected.length) throw new Error("Trait selection contains no scoped traits to inspect");
    const round = integer(input.round, 1, catalog.policy.inspection.max_rounds);
    if (round !== prior.length + 1 || prior.at(-1)?.stop || prior.length >= catalog.policy.inspection.max_rounds) throw new Error("Trait inspection is stopped or assessment round is out of sequence");
    if (!["satisfactory", "needs-work", "inconclusive"].includes(input.verdict) || !Array.isArray(input.findings) || input.findings.length > 32) throw new Error("Invalid trait assessment");
    const evidence = strings(input.evidence_refs ?? [], 16, 1024, false), selected = new Set(selection.selected.map(item => item.id));
    const findings: Finding[] = input.findings.map((item: unknown) => {
      const finding = object(item, ["trait_id", "summary", "evidence_refs"]), id = identifier(finding.trait_id);
      if (!selected.has(id)) throw new Error("Invalid trait assessment finding identity");
      return { trait_id: id, summary: text(finding.summary, 2048), evidence_refs: strings(finding.evidence_refs, 16, 1024, false) };
    });
    const fingerprints = findings.map(findingHash);
    if (new Set(fingerprints).size !== fingerprints.length) throw new Error("Invalid duplicate trait assessment finding");
    const priorFingerprints = new Set(prior.flatMap(item => item.finding_hashes));
    const repeated = fingerprints.some(fingerprint => priorFingerprints.has(fingerprint));
    const noEvidence = (!evidence.length && !findings.some(finding => finding.evidence_refs.length)) || findings.some(finding => !finding.evidence_refs.length);
    const contradictory = input.verdict === "satisfactory" && findings.length > 0;
    const noNewIssue = input.verdict === "needs-work" && !findings.length;
    const effective = noEvidence || contradictory || noNewIssue ? "inconclusive" : input.verdict;
    const stopReason = repeated ? "repeated-finding" : noEvidence ? "no-evidence" : noNewIssue ? "no-new-evidenced-issue" : contradictory ? "contradictory-assessment" : effective === "inconclusive" ? "inconclusive" : effective === "satisfactory" ? "advisory-assessment-complete" : round >= catalog.policy.inspection.max_rounds ? "round-limit" : "";
    return { version: 1, id: randomUUID(), owner: selection.owner, selection_id: selection.id, round, verdict: input.verdict,
      effective_verdict: effective, findings, evidence_refs: evidence, finding_hashes: fingerprints, stop: !!stopReason, stop_reason: stopReason,
      trait_set_sha256: selection.trait_set_sha256, catalog_sha256: selection.catalog_sha256, context_sha256: selection.context_sha256,
      reported_tokens: input.reported_tokens === undefined ? null : integer(input.reported_tokens, 0, Number.MAX_SAFE_INTEGER),
      observed_tokens: input.observed_tokens === undefined ? null : integer(input.observed_tokens, 0, Number.MAX_SAFE_INTEGER), observed_tokens_verified: false,
      token_provenance: "caller-reported-not-runtime-verified", evidence_verification: "caller-reported-not-runtime-verified",
      bhk_event_kind: "advisory-review", official_review_receipt: false, quality: "not-assessed", approval: "not-granted", recorded_at: new Date().toISOString() };
  }
  private assessments(state: TraitState, selection: TraitSelectionRecord, catalog: TraitCatalog): Assessment[] {
    const fields = ["version", "id", "owner", "selection_id", "round", "verdict", "effective_verdict", "findings", "evidence_refs", "finding_hashes", "stop", "stop_reason", "trait_set_sha256", "catalog_sha256", "context_sha256", "recorded_at", "reported_tokens", "observed_tokens", "observed_tokens_verified", "token_provenance", "evidence_verification", "bhk_event_kind", "official_review_receipt", "quality", "approval"];
    const records = state.ids("assessment").map(id => object(state.read("assessment", id), fields)).filter(item => item.selection_id === selection.id).sort((a, b) => a.round - b.round);
    const checked: Assessment[] = [];
    for (const record of records) {
      uuid(record.id); timestamp(record.recorded_at);
      const input = { round: record.round, verdict: record.verdict, findings: record.findings, evidence_refs: record.evidence_refs,
        ...(record.reported_tokens === null ? {} : { reported_tokens: record.reported_tokens }), ...(record.observed_tokens === null ? {} : { observed_tokens: record.observed_tokens }) };
      const rebuilt = this.newAssessment(input, selection, catalog, checked);
      rebuilt.id = record.id; rebuilt.recorded_at = record.recorded_at;
      if (canonical(rebuilt) !== canonical(record)) throw new Error("Invalid trait assessment record integrity");
      checked.push(record as Assessment);
    }
    return checked;
  }
}
