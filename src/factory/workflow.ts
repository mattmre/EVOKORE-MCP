import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { BlobStore } from "./BlobStore";
import { captureFiles } from "./capture";
import { WorkerManager } from "../WorkerManager";
import type { TraitSelectionRecord } from "../traits/contracts";
import { compareStrings } from "../traits/validation";

export type FactoryContext = { withTraitPlan?: <T>(id: string, expected: { work_id: string; source_version: string; workspace_id: string }, run: (plan: any) => Promise<T>) => Promise<T>; getTraitPlan?: (id: string, expected: { work_id: string; source_version: string; workspace_id: string }) => Promise<any>; transport: "http" | "stdio"; owner?: string | null; role?: string | null;
  authorizeWorker?: (toolName: string, args: Record<string, unknown>) => boolean;
  getTraitSelection?: (id: string, expected: { work_id: string; source_version: string; workspace_id: string }) => TraitSelectionRecord | Promise<TraitSelectionRecord> };
export const WORKFLOW_OPERATIONS = ["prepare_dispatch", "execute_dispatch", "reconcile_dispatch", "checkpoint", "resume", "inspect"];
export const WORKFLOW_ARGUMENTS: Record<string, string[]> = {
  prepare_dispatch: ["binding_id", "stage", "instructions", "criteria_ids", "product_ids", "trait_selection_id", "trait_plan_id"],
  execute_dispatch: ["packet_id"], reconcile_dispatch: ["dispatch_id"],
  checkpoint: ["packet_id", "instructions"], resume: ["checkpoint_id"], inspect: ["page_offset", "page_limit"],
};
const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
function canonical(value: any): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
  return JSON.stringify(value);
}
const fail = (reason: string): never => { throw new Error("Factory workflow " + reason); };
function text(value: unknown, label: string, max = 8192): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || /\0/.test(value) || Buffer.from(value).toString("utf8") !== value) fail("invalid " + label);
  return value as string;
}
function ids(value: unknown, max = 64): string[] {
  if (!Array.isArray(value) || !value.length || value.length > max || value.some(v => typeof v !== "string") || new Set(value).size !== value.length) fail("invalid identifiers");
  return value as string[];
}
function relative(value: unknown): string {
  const name = text(value, "test path", 4096).replace(/\\/g, "/");
  if (path.posix.isAbsolute(name) || path.win32.isAbsolute(name) || name.split("/").some(part => !part || part === "." || part === ".." || part.startsWith("-") || /[:\x00-\x1f]/.test(part))) fail("invalid exact test path");
  return name;
}
function operatorBinding(factory: any, id: string, work: any, context: FactoryContext, stage: string): any {
  const binding = factory.dispatchBindings && Object.hasOwn(factory.dispatchBindings, id) ? factory.dispatchBindings[id] : undefined;
  if (!binding || binding.workspaceId !== work.workspace.id || binding.workspaceGeneration !== work.workspace.generation
    || (binding.workId !== undefined && binding.workId !== work.work_id) || !Array.isArray(binding.transports) || !binding.transports.includes(context.transport)
    || !Array.isArray(binding.stages) || !binding.stages.includes(stage) || !Number.isSafeInteger(binding.maxAttempts) || binding.maxAttempts < 1 || binding.maxAttempts > 10
    || !["test_run", "repo_analysis", "security_scan", "benchmark", "factory_role"].includes(binding.workerType)) fail("operator dispatch binding unavailable");
  if (binding.timeoutMs !== undefined && binding.workerType !== "test_run") fail("timeout is unsupported for this worker type");
  if (binding.timeoutMs !== undefined && (!Number.isSafeInteger(binding.timeoutMs) || binding.timeoutMs < 100 || binding.timeoutMs > 600000)) fail("invalid operator timeout");
  if (binding.workerType === "test_run") ids(binding.testFiles, 32).map(relative);
  for (const key of ["allowedActions", "requiredCapabilities"]) if (binding[key] !== undefined) ids(binding[key], 16).forEach(v => text(v, key, 256));
  if (binding.criteriaChecks !== undefined && (!Array.isArray(binding.criteriaChecks) || binding.criteriaChecks.length > 64)) fail("invalid operator criterion checks");
  for (const check of binding.criteriaChecks ?? []) {
    if (!check || !work.criteria.some((c: any) => c.id === check.criterionId) || !["test-file", "repo-clean"].includes(check.check)) fail("invalid operator criterion check");
    if (check.check === "test-file" && (binding.workerType !== "test_run" || !binding.testFiles.includes(relative(check.path)))) fail("criterion check lacks exact test file");
    if (check.check === "repo-clean" && binding.workerType !== "repo_analysis") fail("criterion check lacks repository predicate");
  }
  return binding;
}
function roleControl(binding: any): { control: any; policy_sha256: string } {
  const file = path.resolve(__dirname, "../../configs/model-routing.json");
  const bytes = fs.readFileSync(file);
  if (bytes.length > 1024 * 1024) fail("role policy exceeds bound");
  const { resolveControl } = require(path.resolve(__dirname, "../../scripts/routing/policy.js"));
  text(binding.modelRole, "operator model role", 64);
  const control = resolveControl({ authority: "native", harness: binding.harness ?? "omp", modelRole: binding.modelRole,
    skill: binding.skill, phase: binding.phase, profile: binding.profile, nativeProfile: binding.nativeProfile,
    policy: JSON.parse(bytes.toString("utf8")) });
  if (control.authority !== "native" || control.selection.model !== null) fail("native role authority required");
  return { control, policy_sha256: digest(bytes) };
}
function currentBinding(work: any, configHash: string, role: any): any {
  const latest = new Map<string, any>();
  for (const product of work.products) latest.set(product.id, product);
  return { owner: work.owner, work_id: work.work_id, workspace: work.workspace, source_version: work.current_source_id ?? null,
    criteria_version: work.criteria_version, review_epoch: work.review_epoch,
    product_set_sha256: digest(canonical([...latest.values()].map(p => ({ id: p.id, version: p.version, sha256: p.sha256, source_version: p.source_version })).sort((a,b) => compareStrings(a.id, b.id)))),
    config_sha256: configHash, role_policy_sha256: role.policy_sha256, role_control_sha256: digest(canonical(role.control)) };
}
function validateSource(work: any, store: BlobStore, privateBase: string): void {
  const source = work.sources.find((entry: any) => entry.id === work.current_source_id);
  if (!source || source.manifest_blob !== source.id) fail("current captured source required");
  const manifest = JSON.parse(store.read(source.manifest_blob).toString("utf8"));
  if (manifest.owner !== work.owner || manifest.work_id !== work.work_id || canonical(manifest.workspace) !== canonical(work.workspace)
    || canonical(manifest.files) !== canonical(source.files)) fail("retained source context mismatch");
  const latest = new Map<string, any>();
  for (const product of work.products) latest.set(product.id, product);
  const expected = [...source.files, ...latest.values()];
  const keyed = new Map<string, any>();
  const key = (name: string) => process.platform === "win32" ? name.toLowerCase() : name;
  for (const file of expected) {
    if (file.blob_id !== file.sha256 || store.read(file.blob_id).length !== file.size) fail("retained source or product bytes invalid");
    if (keyed.has(key(file.path)) && canonical(keyed.get(key(file.path))) !== canonical(file)) {
      const prior = keyed.get(key(file.path));
      if (prior.sha256 !== file.sha256 || prior.identity !== file.identity || prior.stamp !== file.stamp) fail("conflicting current source and product");
    }
    keyed.set(key(file.path), file);
  }
  if (keyed.size > 129) fail("source and product scope exceeds capture bound");
  const live = captureFiles(work.workspace.root, [...keyed.values()].map(v => v.path), 4 * 1024 * 1024,
    [captureFiles(privateBase, []).rootPath], 32 * 1024 * 1024);
  if (live.rootIdentity !== work.workspace.physical) fail("workspace identity changed");
  for (const expectedFile of keyed.values()) {
    const actual = live.files.find(file => key(file.path) === key(expectedFile.path));
    if (!actual || actual.sha256 !== expectedFile.sha256 || actual.identity !== expectedFile.identity || actual.stamp !== expectedFile.stamp) fail("source or product changed; capture current inputs");
  }
}
async function traitSelection(context: FactoryContext, id: string | undefined, work: any): Promise<TraitSelectionRecord | undefined> {
  if (!id) return undefined;
  if (!context.getTraitSelection) fail("trusted trait selection callback required");
  const selection = await context.getTraitSelection!(id, { work_id: work.work_id, source_version: work.current_source_id, workspace_id: work.workspace.id });
  if (!selection || selection.id !== id || selection.owner !== work.owner || selection.scope.work_id !== work.work_id || selection.scope.source_version !== work.current_source_id
    || (selection.scope.workspace_id !== undefined && selection.scope.workspace_id !== work.workspace.id)
    || selection.context_bytes !== Buffer.byteLength(selection.context_text) || selection.context_sha256 !== digest(selection.context_text)
    || selection.context_bytes > 4096 || !/^[a-f0-9]{64}$/.test(selection.trait_set_sha256) || !/^[a-f0-9]{64}$/.test(selection.catalog_sha256)) fail("foreign or invalid trait selection");
  return selection;
}
export function workflowBlobs(work: any): string[] {
  return [...(work.packets ?? []).map((p: any) => p.packet_blob), ...(work.checkpoints ?? []).map((c: any) => c.checkpoint_blob),
    ...(work.dispatches ?? []).flatMap((d: any) => d.result_chunks ?? [])];
}
export interface WorkflowEnvironment {
  traitPlanLockHeld?: boolean; work: any; factory: any; configHash: string; context: FactoryContext; store: BlobStore; privateBase: string;
  workers: WorkerManager; assertAdmission: () => void;
  commit: (result: Record<string, any>) => void; publish: () => void;
}
async function traitPlan(context: FactoryContext, id: string | undefined, work: any, binding: any, role: any, stage: string): Promise<any> {
  if (!id) return null;
  requirePermission(context, "traits", { operation: "loop_get", plan_id: id });
  if (!context.getTraitPlan) throw new Error("Factory dispatch trait loop reader unavailable");
  const plan = await context.getTraitPlan(id, { work_id: work.work_id, source_version: work.current_source_id, workspace_id: work.workspace.id });
  if (plan.owner !== work.owner || plan.status !== "proposal-required" || binding.workerType !== "factory_role"
    || stage !== (plan.kind === "selection" ? "trait-selection" : "trait-improvement") || plan.native.policy_sha256 !== role.policy_sha256) fail("trait loop role/stage binding mismatch");
  for (const key of ["modelRole", "harness", "authority", "selection", "nativeProfile"]) if (canonical(plan.native.control[key]) !== canonical(role.control[key])) fail("trait loop native control mismatch");
  return plan;
}
async function fresh(packet: any, env: WorkflowEnvironment): Promise<any> {
  const { work, factory, context, store } = env;
  env.assertAdmission();
  const binding = operatorBinding(factory, packet.binding_id, work, context, packet.stage);
  const role = roleControl(binding);
  if (canonical(packet.binding) !== canonical(currentBinding(work, env.configHash, role))) fail("packet or checkpoint is stale");
  const body = JSON.parse(store.read(packet.packet_blob).toString("utf8"));
  if (body.work_id !== work.work_id || body.owner !== work.owner || body.packet_id !== packet.id || canonical(body.binding) !== canonical(packet.binding)
    || digest(body.prompt) !== packet.prompt_sha256 || Buffer.byteLength(body.prompt) !== packet.prompt_bytes) fail("retained dispatch packet mismatch");
  const selection = await traitSelection(context, packet.trait_selection_id, work);
  if ((selection?.catalog_sha256 ?? null) !== (packet.trait_catalog_sha256 ?? null) || (selection?.trait_set_sha256 ?? null) !== (packet.trait_set_sha256 ?? null) || (selection?.context_sha256 ?? null) !== (packet.traits_context_sha256 ?? null)) fail("trait selection changed");
  const loop = await traitPlan(context, packet.trait_plan_id, work, binding, role, packet.stage);
  if ((loop?.binding_sha256 ?? null) !== (packet.trait_plan_binding_sha256 ?? null) || (loop && body.task.instructions !== loop.prompt)) fail("trait loop packet changed");
  validateSource(work, store, env.privateBase);
  env.assertAdmission();
  return { binding, role, body };
}
function requirePermission(context: FactoryContext, name: string, args: Record<string, unknown>): void {
  if (context.authorizeWorker?.(name, args) !== true) fail("existing " + name + " permission required");
}
async function retainResult(store: BlobStore, state: any): Promise<{ result_chunks: string[]; result_sha256: string; result_bytes: number }> {
  const bytes = Buffer.from(JSON.stringify(state));
  if (bytes.length > 8 * 1024 * 1024) fail("worker result exceeds retained bound");
  const result_chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 4 * 1024 * 1024) result_chunks.push(await store.put(bytes.subarray(offset, offset + 4 * 1024 * 1024)));
  return { result_chunks, result_sha256: digest(bytes), result_bytes: bytes.length };
}
type TechnicalOutcome = "positive" | "negative" | "indeterminate";
function criterionOutcomes(binding: any, packet: any, state: any): Map<string, TechnicalOutcome> {
  const outcomes = new Map<string, TechnicalOutcome>();
  const observed = state?.processExited === true;
  const completed = observed && state.status === "complete" && state.completionReceived === true && state.exitCode === 0 && !state.exitSignal;
  const result = state?.result;
  const key = (name: string) => process.platform === "win32" ? path.resolve(name).toLowerCase() : path.resolve(name);
  for (const id of packet.criteria_ids as string[]) {
    const checks = (binding.criteriaChecks ?? []).filter((check: any) => check.criterionId === id);
    if (!observed || !checks.length) { outcomes.set(id, "indeterminate"); continue; }
    if (!completed) { outcomes.set(id, "negative"); continue; }
    const values: TechnicalOutcome[] = checks.map((check: any): TechnicalOutcome => {
      if (check.check === "repo-clean") {
        if (result?.commandsSuccessful !== true || !Number.isSafeInteger(result?.uncommittedFiles) || result.uncommittedFiles < 0) return "indeterminate";
        return result.uncommittedFiles === 0 ? "positive" : "negative";
      }
      if (!Array.isArray(result?.testFiles) || result?.outputComplete !== true) return "indeterminate";
      const expected = new Set<string>(binding.testFiles.map((name: string) => key(path.resolve(packet.binding.workspace.root, name))));
      const actual = result.testFiles.map((file: any) => typeof file?.path === "string" ? key(file.path) : null);
      if (actual.length !== expected.size || new Set(actual).size !== expected.size || actual.some((name: string | null) => name === null || !expected.has(name))) return "indeterminate";
      const file = result.testFiles.find((entry: any) => key(entry.path) === key(path.resolve(packet.binding.workspace.root, check.path)));
      if (file?.status === "failed") return "negative";
      if (result.reportValid !== true || !file || file.status !== "passed" || !Number.isSafeInteger(file.assertions) || file.assertions < 1 || file.passed !== file.assertions) return "indeterminate";
      return "positive";
    });
    outcomes.set(id, values.includes("negative") ? "negative" : values.every(value => value === "positive") ? "positive" : "indeterminate");
  }
  return outcomes;
}
function coverage(binding: any, packet: any, state: any): string[] {
  return [...criterionOutcomes(binding, packet, state)].filter(([, value]) => value === "positive").map(([id]) => id);
}
export async function inspectWorkflow(env: WorkflowEnvironment, offset = 0, limit = 5, workspaceState = "current"): Promise<Record<string, any>> {
  const { work } = env;
  const packets = work.packets ?? [], dispatches = work.dispatches ?? [], checkpoints = work.checkpoints ?? [];
  const states = new Map<string, string>();
  const scanPackets = packets.slice(-128), scanDispatches = dispatches.slice(-128);
  for (const packet of scanPackets) {
    try { if (workspaceState !== "current") throw new Error(); await fresh(packet, env); states.set(packet.id, "current"); }
    catch { states.set(packet.id, "stale-or-unavailable"); }
  }
  const positive = new Set<string>(), negative = new Set<string>(), indeterminate = new Set<string>();
  const failedDispatches: string[] = [], uncertainDispatches: string[] = [];
  for (const dispatch of scanDispatches) if (states.get(dispatch.packet_id) === "current") {
    const packet = packets.find((p: any) => p.id === dispatch.packet_id);
    try {
      if (canonical(dispatch.binding) !== canonical(packet.binding) || !Array.isArray(dispatch.result_chunks) || !dispatch.result_chunks.length) throw new Error("Current attempt has no bound observation");
      const bytes = Buffer.concat(dispatch.result_chunks.map((id: string) => env.store.read(id)));
      const state = JSON.parse(bytes.toString("utf8"));
      if (digest(bytes) !== dispatch.result_sha256 || state.workerId !== dispatch.worker_id || state.workerScript !== dispatch.worker_type || state.options?.factoryClaim !== dispatch.claim_nonce) throw new Error("Current attempt observation is invalid");
      const binding = operatorBinding(env.factory, packet.binding_id, work, env.context, packet.stage);
      const outcomes = criterionOutcomes(binding, packet, state);
      // A pending claim cannot become accepted merely because its worker has
      // produced a file. Explicit terminal reconciliation remains mandatory.
      if (!["succeeded", "failed"].includes(dispatch.status)) throw new Error("Attempt is not reconciled");
      for (const [id, value] of outcomes) (value === "positive" ? positive : value === "negative" ? negative : indeterminate).add(id);
      if ([...outcomes.values()].includes("negative")) failedDispatches.push(dispatch.id);
      if ([...outcomes.values()].includes("indeterminate")) uncertainDispatches.push(dispatch.id);
    } catch {
      for (const id of packet.criteria_ids) indeterminate.add(id);
      uncertainDispatches.push(dispatch.id);
    }
  }
  const incomplete = packets.length > 128 || dispatches.length > 128;
  if (incomplete) for (const criterion of work.criteria) indeterminate.add(criterion.id);
  const covered = new Set([...positive].filter(id => !negative.has(id) && !indeterminate.has(id)));
  const contradictory = [...positive].filter(id => negative.has(id));
  const uncovered = work.criteria.map((c: any) => c.id).filter((id: string) => !covered.has(id));
  const pending = dispatches.filter((d: any) => ["claimed", "dispatched", "parked"].includes(d.status));
  const pageRows = (rows: any[]) => {
    const values: any[] = []; let remaining = 16384;
    for (const row of rows.slice(offset, offset + limit)) {
      const size = Buffer.byteLength(JSON.stringify(row)); if (size > remaining) break;
      values.push(row); remaining -= size;
    }
    return values;
  };
  const pages = { packets: pageRows(packets.map((p: any) => ({ ...p, freshness: states.get(p.id) ?? "outside-bounded-scan" }))),
    dispatches: pageRows(dispatches.map(({ claim_nonce, ...d }: any) => d)), checkpoints: pageRows(checkpoints) };
  return { work_id: work.work_id, revision: work.revision, workspace_state: workspaceState,
    packets: pages.packets,
    dispatches: pages.dispatches, checkpoints: pages.checkpoints,
    history: Object.fromEntries([["packets", packets], ["dispatches", dispatches], ["checkpoints", checkpoints]].map(([name, rows]: any) => [name, { total: rows.length, offset, next_offset: Math.min(rows.length, offset + pages[name as keyof typeof pages].length), complete: offset + pages[name as keyof typeof pages].length >= rows.length }])),
    covered_criteria: [...covered], uncovered_criteria: uncovered, failed_criteria: [...negative], contradictory_criteria: contradictory, indeterminate_criteria: [...indeterminate],
    current_failed_dispatch_ids: failedDispatches, current_indeterminate_dispatch_ids: uncertainDispatches, inspection_scan_incomplete: incomplete, scan_limit: 128, stale_packet_ids: scanPackets.filter((p: any) => states.get(p.id) !== "current").map((p: any) => p.id),
    unresolved_dispatch_count: pending.length, unresolved_dispatch_ids: pending.slice(0, 64).map((d: any) => d.id),
    required_next_actions: [...(incomplete ? ["Complete bounded history inspection before asserting criterion coverage"] : []), ...(negative.size ? ["Resolve failed or contradictory current technical checks; an earlier success does not supersede them"] : []), ...(pending.length ? ["Explicitly reconcile pending or parked dispatches; never retry unknown side effects"] : []), ...(uncovered.length ? ["Obtain actual applicable checks for every uncovered criterion"] : []), "Complete required independent review and human approval separately"],
    quality: "not-assessed", approval: "not-granted", inspection: "read-only; no model calls", source_coverage: "explicit-files-only" };
}
export async function workflowOperation(operation: string, args: Record<string, unknown>, env: WorkflowEnvironment): Promise<Record<string, any>> {
  const { work, store, factory, context } = env;
  const planId = operation === "prepare_dispatch" ? args.trait_plan_id : operation === "execute_dispatch" ? (work.packets ?? []).find((p: any) => p.id === args.packet_id)?.trait_plan_id : undefined;
  if (planId && !env.traitPlanLockHeld) {
    requirePermission(context, "traits", { operation: "loop_get", plan_id: planId });
    const admit = context.withTraitPlan;
    if (!admit) fail("serialized trait admission unavailable");
    return admit!(text(planId, "trait plan id", 64), { work_id: work.work_id, source_version: work.current_source_id, workspace_id: work.workspace.id },
      () => workflowOperation(operation, args, { ...env, traitPlanLockHeld: true }));
  }
  const result = (fields: any) => ({ work_id: work.work_id, revision: work.revision + 1, ...fields, quality: "not-assessed", approval: "not-granted" });
  if (operation === "prepare_dispatch") {
    const bindingId = text(args.binding_id, "binding id", 64), stage = text(args.stage, "stage", 64);
    const binding = operatorBinding(factory, bindingId, work, context, stage), role = roleControl(binding);
    validateSource(work, store, env.privateBase);
    const criteria = ids(args.criteria_ids);
    if (criteria.some(id => !work.criteria.some((c: any) => c.id === id))) fail("unknown packet criterion");
    const productIds = args.product_ids === undefined ? [] : ids(args.product_ids, 8);
    const expectedProducts = productIds.map(id => work.products.filter((p: any) => p.id === id).at(-1));
    if (expectedProducts.some(p => !p || p.source_version !== work.current_source_id)) fail("foreign or obsolete expected product");
    const instructions = text(args.instructions, "complete instructions");
    const loop = await traitPlan(context, args.trait_plan_id === undefined ? undefined : text(args.trait_plan_id, "trait plan id", 64), work, binding, role, stage);
    if (loop && (loop.prompt !== instructions || (work.packets ?? []).some((p: any) => p.trait_plan_id === loop.id))) fail("trait loop instructions differ or packet already prepared");
    const selection = await traitSelection(context, args.trait_selection_id === undefined ? undefined : text(args.trait_selection_id, "trait selection id", 64), work);
    const id = randomUUID(), exactBinding = currentBinding(work, env.configHash, role);
    const task = { work_id: work.work_id, stage, source_version: work.current_source_id, criteria: work.criteria.filter((c: any) => criteria.includes(c.id)),
      expected_products: expectedProducts.map(p => ({ id: p.id, version: p.version, sha256: p.sha256, blob_id: p.blob_id })),
      allowed_actions: binding.allowedActions ?? [], required_capabilities: binding.requiredCapabilities ?? [], instructions };
    const prefix = `[EVOKORE model role: ${role.control.modelRole}] ${role.control.guide}\nPreserve all supplied acceptance and panel depth requirements. Native permissions remain mandatory. Technical completion grants no quality or human approval.\n\n`;
    const budgets = require(path.resolve(__dirname, "../../scripts/routing/prompt-budget.js"));
    const envelope = prefix + JSON.stringify({ ...task, instructions: "" });
    if (loop && (Buffer.byteLength(envelope) > budgets.traitPlanEnvelopeBytes || selection)) fail("trait loop factory envelope exceeds reserved budget or adds extra trait context");
    const baseline = prefix + JSON.stringify(task);
    const appended = selection ? "\n\nAdvisory traits (existing panel and gate requirements remain mandatory):\n" + selection.context_text : "";
    const prompt = baseline + appended;
    if (Buffer.byteLength(prompt) > 12000) fail("complete role instructions and trait context exceed native prompt bound");
    const body = { version: 1, owner: work.owner, work_id: work.work_id, packet_id: id, binding: exactBinding, task, control: role.control, prompt };
    const packet = { id, binding_id: bindingId, stage, binding: exactBinding, trait_plan_id: loop?.id ?? null, trait_plan_binding_sha256: loop?.binding_sha256 ?? null, criteria_ids: criteria, product_ids: productIds,
      packet_blob: await store.put(Buffer.from(JSON.stringify(body))), prompt_sha256: digest(prompt), prompt_bytes: Buffer.byteLength(prompt),
      baseline_prompt_bytes: Buffer.byteLength(baseline), traits_context_bytes: selection?.context_bytes ?? 0, traits_appended_bytes: Buffer.byteLength(appended),
      trait_selection_id: selection?.id ?? null, trait_set_sha256: selection?.trait_set_sha256 ?? null, trait_catalog_sha256: selection?.catalog_sha256 ?? null, traits_context_sha256: selection?.context_sha256 ?? null,
      execution_support: binding.workerType === "factory_role" && role.control.harness !== "omp" ? "advisory-only-unsupported-host" : "native-worker",
      recorded_at: new Date().toISOString() };
    (work.packets ??= []).push(packet);
    const response = result({ packet }); env.commit(response); return response;
  }
  if (operation === "checkpoint") {
    const packet = (work.packets ?? []).find((p: any) => p.id === args.packet_id);
    if (!packet) fail("packet not bound to this work item");
    await fresh(packet, env);
    const instructions = text(args.instructions, "checkpoint instructions");
    const id = randomUUID();
    const checkpoint = { id, packet_id: packet.id, binding: packet.binding,
      checkpoint_blob: await store.put(Buffer.from(JSON.stringify({ version: 1, owner: work.owner, work_id: work.work_id, checkpoint_id: id, packet_id: packet.id, binding: packet.binding, instructions }))),
      provenance: "caller-context-only", recorded_at: new Date().toISOString() };
    (work.checkpoints ??= []).push(checkpoint);
    const response = result({ checkpoint }); env.commit(response); return response;
  }
  if (operation === "resume") {
    const checkpoint = (work.checkpoints ?? []).find((c: any) => c.id === args.checkpoint_id);
    const previous = (work.packets ?? []).find((p: any) => p.id === checkpoint?.packet_id);
    if (!checkpoint || !previous) fail("checkpoint not bound to this work item");
    if (previous.trait_plan_id) fail("trait loop resumes require a new explicit plan; no automatic repeated inference");
    const { body } = await fresh(previous, env);
    const retained = JSON.parse(store.read(checkpoint.checkpoint_blob).toString("utf8"));
    if (retained.owner !== work.owner || retained.work_id !== work.work_id || retained.checkpoint_id !== checkpoint.id || retained.packet_id !== previous.id
      || canonical(retained.binding) !== canonical(previous.binding) || canonical(checkpoint.binding) !== canonical(previous.binding)) fail("foreign or stale checkpoint body");
    const prompt = body.prompt + "\n\nRetained continuation context (does not authorize retry or change requirements):\n" + text(retained.instructions, "checkpoint context");
    if (Buffer.byteLength(prompt) > 12000) fail("complete resumed instructions exceed native prompt bound");
    const id = randomUUID(), packet = { ...previous, id, checkpoint_id: checkpoint.id, resumed_from: previous.id,
      packet_blob: await store.put(Buffer.from(JSON.stringify({ ...body, packet_id: id, prompt }))),
      prompt_sha256: digest(prompt), prompt_bytes: Buffer.byteLength(prompt), recorded_at: new Date().toISOString() };
    (work.packets ??= []).push(packet);
    const response = result({ packet, execution: "requires-explicit-execute-dispatch" }); env.commit(response); return response;
  }
  if (operation === "execute_dispatch") {
    const packet = (work.packets ?? []).find((p: any) => p.id === args.packet_id);
    if (!packet) fail("packet not bound to this work item");
    const { binding, role, body } = await fresh(packet, env);
    if (packet.trait_plan_id && (work.dispatches ?? []).some((d: any) => d.packet_id === packet.id)) fail("trait loop already claimed its single dispatch");
    if (binding.workerType === "factory_role" && role.control.harness !== "omp") fail("host execution unsupported; advisory packet only");
    const prior = (work.dispatches ?? []).filter((d: any) => d.binding_id === packet.binding_id && d.stage === packet.stage);
    if (prior.some((d: any) => ["claimed", "dispatched", "parked"].includes(d.status))) fail("unknown or active side effects require explicit reconciliation");
    if (prior.length >= binding.maxAttempts) fail("operator attempt limit reached; work is parked");
    const id = randomUUID(), workerId = "factory-" + randomUUID(), claim = randomUUID();
    const sessionId = "factory-" + digest(work.owner + ":" + work.work_id);
    const inputFiles = new Map<string, any>();
    for (const file of work.sources.find((s: any) => s.id === work.current_source_id).files) inputFiles.set(file.path, file);
    const latestProducts = new Map<string, any>();
    for (const product of work.products) latestProducts.set(product.id, product);
    for (const product of latestProducts.values()) inputFiles.set(product.path, product);
    const options: Record<string, unknown> = { cwd: work.workspace.root, factoryClaim: claim,
      factoryAdmission: { configPath: process.env.EVOKORE_MCP_CONFIG_PATH || path.resolve(__dirname, "../../mcp.config.json"), configSha256: env.configHash,
        workspaceIdentity: work.workspace.physical, files: [...inputFiles.values()].map(({ path, sha256, identity, stamp }) => ({ path, sha256, identity, stamp })) },
      ...(binding.workerType === "test_run" ? { factoryExact: true, testFiles: binding.testFiles.map(relative), timeoutMs: binding.timeoutMs ?? 120000 } : {}),
      ...(binding.workerType === "repo_analysis" ? { includePRs: false } : {}),
      ...(binding.workerType === "factory_role" ? { control: role.control, prompt: body.prompt } : {}) };
    const toolArgs = { session_id: sessionId, worker_type: binding.workerType, options };
    requirePermission(context, "worker_dispatch", toolArgs);
    env.assertAdmission(); validateSource(work, store, env.privateBase);
    const dispatch = { id, packet_id: packet.id, binding_id: packet.binding_id, stage: packet.stage, binding: packet.binding,
      worker_id: workerId, worker_type: binding.workerType, session_id: sessionId, claim_nonce: claim, status: "claimed",
      attempt: prior.length + 1, side_effects: "unknown-until-observed-exit", provenance: "server-execution-claim", recorded_at: new Date().toISOString() };
    (work.dispatches ??= []).push(dispatch);
    work.attempts.push({ id, dispatch_id: id, packet_id: packet.id, status: "started", summary: "Durable execution claim before worker launch",
      provenance: "server-execution-claim", source_version: work.current_source_id, criteria_version: work.criteria_version, review_epoch: work.review_epoch,
      recorded_at: dispatch.recorded_at });
    const response = result({ dispatch: { ...dispatch, claim_nonce: undefined }, replay_policy: "never-execute-on-replay" });
    // The replay response and uncertain attempt are durable BEFORE any fork/provider.
    env.commit(response);
    try {
      env.assertAdmission(); requirePermission(context, "worker_dispatch", toolArgs);
      env.workers.dispatchFactoryWorker(sessionId, binding.workerType, options, workerId);
      dispatch.status = "dispatched";
    } catch { dispatch.status = "parked"; }
    response.dispatch = { ...dispatch, claim_nonce: undefined }; env.publish();
    return response;
  }
  if (operation === "reconcile_dispatch") {
    const dispatch = (work.dispatches ?? []).find((d: any) => d.id === args.dispatch_id);
    if (!dispatch) fail("dispatch not bound to this work item");
    const packet = (work.packets ?? []).find((p: any) => p.id === dispatch.packet_id);
    if (!packet) fail("dispatch packet missing");
    if (dispatch.binding?.owner !== work.owner || dispatch.binding?.work_id !== work.work_id || canonical(dispatch.binding) !== canonical(packet.binding)) fail("foreign dispatch binding");
    // A child may intentionally change source/product bytes. Observe its real
    // exit even then, but never count the obsolete packet as current coverage.
    let binding: any, inputFresh = false;
    try { binding = (await fresh(packet, env)).binding; inputFresh = true; } catch { /* Preserve stale execution evidence. */ }
    env.assertAdmission();
    const toolArgs = { session_id: dispatch.session_id, worker_id: dispatch.worker_id };
    requirePermission(context, "worker_context", toolArgs);
    if (["succeeded", "failed"].includes(dispatch.status)) {
      const response = result({ dispatch: { ...dispatch, claim_nonce: undefined }, terminal_observation: "retained-immutable" });
      env.commit(response); return response;
    }
    const state: any = env.workers.readFactoryWorkerState(dispatch.session_id, dispatch.worker_id);
    if (!state || state.workerId !== dispatch.worker_id || state.workerScript !== dispatch.worker_type || state.options?.factoryClaim !== dispatch.claim_nonce) {
      dispatch.status = "parked"; dispatch.reconciliation = "missing-or-foreign-worker-observation";
    } else {
      Object.assign(dispatch, await retainResult(store, state));
      if (state.processExited !== true) { dispatch.status = "parked"; dispatch.reconciliation = "actual-process-exit-not-observed"; }
      else {
        const success = state.status === "complete" && state.completionReceived === true && state.exitCode === 0 && !state.exitSignal;
        dispatch.status = success ? "succeeded" : "failed"; dispatch.exit_code = state.exitCode; dispatch.exit_signal = state.exitSignal;
        dispatch.side_effects = "process-exit-observed; product-and-review-checks-required";
        dispatch.reconciliation = "actual-process-exit-observed"; dispatch.covered_criteria = success && inputFresh ? coverage(binding, packet, state) : [];
        dispatch.effective_model = state.result?.resolvedModelIdentity ?? null; dispatch.effective_effort = state.result?.resolvedThinkingLevel ?? null;
      }
    }
    const attempt = work.attempts.find((entry: any) => entry.dispatch_id === dispatch.id);
    if (attempt) { attempt.status = dispatch.status === "succeeded" ? "completed" : dispatch.status === "failed" ? "failed" : "interrupted";
      attempt.provenance = "server-worker-observation"; attempt.exit_observed = ["succeeded", "failed"].includes(dispatch.status); }
    dispatch.input_freshness = inputFresh ? "current" : "stale-or-unavailable";
    dispatch.reconciled_at = new Date().toISOString();
    const response = result({ dispatch: { ...dispatch, claim_nonce: undefined } }); env.commit(response); return response;
  }
  return fail("unsupported operation");
}
