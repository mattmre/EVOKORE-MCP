import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { Tool, CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { resolveEvokoreHome } from "./evokoreHome";
import { acquireSessionFileLock } from "./sessionFileLock";
import { atomicReplaceSync, readFileRetrySync } from "./atomicReplace";
import { privateDirectory } from "./factory/privateState";
import { captureFiles, workspaceIdentity } from "./factory/capture";
import { BlobStore } from "./factory/BlobStore";
import { observeBhk } from "./factory/bhk";
import { inspectEvidence, reviewBinding } from "./factory/evidence";
import { compareStrings } from "./traits/validation";
import { WorkerManager } from "./WorkerManager";
import { WORKFLOW_OPERATIONS, WORKFLOW_ARGUMENTS, workflowOperation, inspectWorkflow, workflowBlobs, type FactoryContext } from "./factory/workflow";

type Context = FactoryContext;
type Criterion = { id: string; description: string };
type Workspace = { id: string; root: string; generation: string; physical: string };
type Stored = { version: 1; owner: string; work_id: string; revision: number; title: string;
  workspace: Workspace; criteria: Criterion[]; criteria_version: number; review_epoch: number;
  requests: Array<{ id: string; sha256: string; result: Record<string, unknown> }>;
  packets?: any[]; dispatches?: any[]; checkpoints?: any[]; attempts: any[]; products: any[]; sources: any[]; reviews: any[]; review_reopens?: any[]; criteria_amendments?: any[]; bhk_observations?: any[]; current_source_id?: string; created_at: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SLUG = /^[a-z][a-z0-9-]{0,63}$/;
const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
function canonical(value: any): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
  return JSON.stringify(value);
}
function requireText(value: unknown, label: string, max = 512): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes(String.fromCharCode(0)) || Buffer.from(value).toString("utf8") !== value) throw new Error("Invalid " + label);
  return value;
}
function exactKeys(args: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(args).some(key => !allowed.includes(key))) throw new Error("Unsupported factory argument");
}
function parseCriteria(input: unknown): Criterion[] {
  if (!Array.isArray(input) || !input.length || input.length > 64) throw new Error("Invalid work criteria");
  const seen = new Set<string>();
  return input.map((item: any) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Invalid work criterion");
    exactKeys(item, ["id", "description"]);
    const id = requireText(item.id, "criterion id", 64);
    if (!SLUG.test(id) || seen.has(id)) throw new Error("Invalid or duplicate criterion id");
    seen.add(id); return { id, description: requireText(item.description, "criterion description", 4096) };
  });
}
function identity(root: string): string { return workspaceIdentity(root); }
function workspaceRegistration(factory: any, workspaceId: unknown, owner: string): any {
  if (typeof workspaceId !== "string" || !SLUG.test(workspaceId) || !factory.workspaces || !Object.hasOwn(factory.workspaces, workspaceId))
    throw new Error("Factory workspace unavailable for this owner");
  const registration = factory.workspaces[workspaceId];
  if (!registration || registration.owner !== owner) throw new Error("Factory workspace unavailable for this owner");
  return registration;
}
function registeredWorkspace(factory: any, workspaceId: unknown, owner: string): Workspace {
  const registration = workspaceRegistration(factory, workspaceId, owner);
  const configuredRoot = requireText(registration.root, "workspace root", 4096);
  if (!path.isAbsolute(configuredRoot)) throw new Error("Invalid absolute workspace root");
  const root = fs.realpathSync(configuredRoot);
  return { id: workspaceId as string, root, generation: requireText(registration.generation, "workspace generation", 128), physical: identity(root) };
}
function publicRecord(record: Stored, offset = 0, limit = 5): Record<string, unknown> {
  const collections: Record<string, any[]> = { attempts: record.attempts, products: record.products,
    sources: record.sources.map(({ files, ...source }) => ({ ...source, file_count: files.length })),
    reviews: record.reviews, review_reopens: record.review_reopens ?? [],
    criteria_amendments: record.criteria_amendments ?? [], bhk_observations: record.bhk_observations ?? [], packets: record.packets ?? [], dispatches: (record.dispatches ?? []).map(({ claim_nonce, ...entry }) => entry), checkpoints: record.checkpoints ?? [] };
  const pages: Record<string, any> = {}, history: Record<string, any> = {};
  for (const [name, items] of Object.entries(collections)) {
    let remaining = 16 * 1024; // Independent budgets prevent later collections starving.
    const start = Math.min(offset, items.length), values = [];
    for (const item of items.slice(start, start + limit)) {
      const size = Buffer.byteLength(JSON.stringify(item));
      if (size > remaining) break;
      remaining -= size; values.push(item);
    }
    pages[name] = values;
    history[name] = { total: items.length, offset: start, next_offset: start + values.length,
      complete: start + values.length === items.length };
  }
  return { work_id: record.work_id, revision: record.revision, title: record.title,
    workspace: { id: record.workspace.id, generation: record.workspace.generation },
    criteria: record.criteria, criteria_version: record.criteria_version, review_epoch: record.review_epoch,
    ...pages, history, quality: "not-assessed", approval: "not-granted" };
}

export class FactoryWorkItemManager {
  constructor(private readonly workers = new WorkerManager()) {}
  getTools(): Tool[] {
    return [{
      name: "factory_workitem", title: "Native factory work items",
      description: "Durable owner-bound work records. Configure factory.operatorPrincipal and factory.workspaces first. Records do not grant quality or human approval.",
      inputSchema: { type: "object", properties: {
        operation: { type: "string", enum: ["create", "get", "record_attempt", "capture_source", "capture_artifact", "read_blob", "record_review", "verify", "reopen_review", "amend_criteria", "observe_bhk", "status", ...WORKFLOW_OPERATIONS] },
        work_id: { type: "string" }, request_id: { type: "string" },
        workspace_id: { type: "string" }, title: { type: "string" },
        paths: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 128 },
        path: { type: "string" }, source_version: { type: "string" }, product_id: { type: "string" },
        packet_id: { type: "string" }, dispatch_id: { type: "string" }, checkpoint_id: { type: "string" },
        stage: { type: "string" }, instructions: { type: "string" }, trait_selection_id: { type: "string" }, trait_plan_id: { type: "string" },
        product_ids: { type: "array", items: { type: "string" }, maxItems: 8 },
        binding: { type: "object" }, criteria_ids: { type: "array", items: { type: "string" }, minItems: 1 },
        reviewer: { type: "string" }, verdict: { type: "string", enum: ["satisfactory", "needs-work", "rejected"] }, rationale: { type: "string" }, reason: { type: "string" }, binding_id: { type: "string" },
        blob_id: { type: "string" }, offset: { type: "integer", minimum: 0 }, byte_limit: { type: "integer", minimum: 1, maximum: 65536 },
        expected_revision: { type: "integer", minimum: 0 },
        page_offset: { type: "integer", minimum: 0 }, page_limit: { type: "integer", minimum: 1, maximum: 20 },
        attempt: { type: "object", properties: { status: { type: "string", enum: ["started", "failed", "interrupted", "completed"] }, summary: { type: "string" } }, required: ["status", "summary"], additionalProperties: false },
        criteria: { type: "array", items: { type: "object", properties: {
          id: { type: "string" }, description: { type: "string" } }, required: ["id", "description"], additionalProperties: false } },
      }, required: ["operation"], additionalProperties: false },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }];
  }
  isFactoryTool(name: string): boolean { return name === "factory_workitem"; }
  async handleToolCall(args: Record<string, unknown>, context: Context): Promise<CallToolResult> {
    try {
      const result = await this.execute(args, context);
      return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
    } catch (error: any) {
      // Inputs and filesystem paths are not copied into an error response.
      const message = typeof error?.message === "string" && /^(Invalid |Unsupported factory|Factory work item |Factory request |Factory revision |Factory workspace |Factory authenticated |Factory setup |Factory capture |Factory retained |Factory review |Factory workflow )/.test(error.message)
        ? error.message : "Factory private state unavailable; inspect operator diagnostics";
      console.error("[EVOKORE Factory] operation failed", typeof error?.code === "string" ? error.code : "FACTORY_ERROR");
      return { isError: true, content: [{ type: "text", text: JSON.stringify({ error: message }) }] };
    }
  }
  private async execute(args: Record<string, unknown>, context: Context): Promise<Record<string, unknown>> {
    if (!args || typeof args !== "object" || Array.isArray(args) || Buffer.byteLength(canonical(args)) > 32768) throw new Error("Invalid factory request");
    const operation = args.operation;
    if (!["create", "get", "record_attempt", "capture_source", "capture_artifact", "read_blob", "record_review", "verify", "reopen_review", "amend_criteria", "observe_bhk", "status", ...WORKFLOW_OPERATIONS].includes(operation as string)) throw new Error("Unsupported factory operation");
    const permitted: Record<string, string[]> = {
      create: ["operation", "work_id", "request_id", "workspace_id", "title", "criteria"],
      get: ["operation", "work_id", "page_offset", "page_limit"],
      status: ["operation"],
      record_attempt: ["operation", "work_id", "request_id", "expected_revision", "attempt"],
      capture_source: ["operation", "work_id", "request_id", "expected_revision", "paths"],
      capture_artifact: ["operation", "work_id", "request_id", "expected_revision", "path", "source_version", "product_id"],
      read_blob: ["operation", "work_id", "blob_id", "offset", "byte_limit"],
      record_review: ["operation", "work_id", "request_id", "expected_revision", "binding", "criteria_ids", "reviewer", "verdict", "rationale"],
      verify: ["operation", "work_id", "product_id"],
      reopen_review: ["operation", "work_id", "request_id", "expected_revision", "reason"],
      amend_criteria: ["operation", "work_id", "request_id", "expected_revision", "criteria", "reason"],
      observe_bhk: ["operation", "work_id", "request_id", "expected_revision", "binding_id"],
    };
    for (const [name, extra] of Object.entries(WORKFLOW_ARGUMENTS)) permitted[name] = ["operation", "work_id", ...extra,
      ...(name === "inspect" ? [] : ["request_id", "expected_revision"])];
    exactKeys(args, permitted[operation as string]);
    const configPath = process.env.EVOKORE_MCP_CONFIG_PATH || path.resolve(__dirname, "../mcp.config.json");
    const configBytes = fs.readFileSync(configPath);
    if (configBytes.length > 1024 * 1024) throw new Error("Factory setup configuration exceeds limit");
    const factory = JSON.parse(configBytes.toString("utf8")).factory;
    if (operation === "status") {
      if (context.transport === "http" && (typeof context.owner !== "string" || !context.owner.trim())) throw new Error("Factory authenticated owner required");
      return { configured: !!factory && typeof factory === "object" && !!factory.workspaces
          && (context.transport === "http" || (typeof factory.operatorPrincipal === "string" && !!factory.operatorPrincipal.trim())),
        required_setup: ["factory.operatorPrincipal for stdio/CLI", "owner-bound factory.workspaces with root and generation",
          "existing tool permissions", "optional exact factory.bhkBindings for explicit BHK observation", "explicit factory.dispatchBindings and separate worker permissions for execution"],
        native_roles: "host-authoritative", quality: "not-assessed", approval: "not-granted",
        state_creation: "none", source_coverage: "explicit-files-only", history: "bounded-pages; complete blobs retained",
        source_session_identity: "operator-configured-unverified", windows_delivery_receipts: "not-certified" };
    }
    if (typeof args.work_id !== "string" || !UUID.test(args.work_id)) throw new Error("Invalid canonical work UUID");
    if (!factory || typeof factory !== "object") throw new Error("Factory setup requires operatorPrincipal and registered workspaces");
    const owner = context.transport === "http" ? context.owner : factory.operatorPrincipal;
    if (typeof owner !== "string" || !owner.trim() || owner.length > 256 || [...owner].some(character => character.charCodeAt(0) < 32)) throw new Error(context.transport === "http" ? "Factory authenticated owner required" : "Factory setup requires operatorPrincipal");
    // Authorize a creation target before creating any factory state or lock.
    const creationWorkspace = operation === "create" ? registeredWorkspace(factory, args.workspace_id, owner) : undefined;
    const home = resolveEvokoreHome(), base = path.join(home, "factory");
    // Capture and freshness checks exclude the whole runtime home, including sibling worker and trait stores.
    if (operation !== "create" && !fs.existsSync(path.join(base, hash(owner), args.work_id + ".json"))) throw new Error("Factory work item not found");
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    privateDirectory(base);
    const ownerPath = path.join(base, hash(owner)); privateDirectory(ownerPath);
    const file = path.join(ownerPath, args.work_id + ".json");
    const release = await acquireSessionFileLock(file + ".lock");
    try {
      // A queued request must not act on a registration revoked while waiting.
      // Reject any changed admission snapshot before reading retained or live data.
      if (!fs.readFileSync(configPath).equals(configBytes))
        throw new Error("Factory workspace configuration changed while waiting; retry with current authorization");
      let current: Stored | undefined;
      try {
        const st = fs.lstatSync(file);
        if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size > 16 * 1024 * 1024) throw new Error("Invalid factory state file");
        current = JSON.parse(readFileRetrySync(file, "utf8"));
        if (current?.version !== 1 || current.owner !== owner || current.work_id !== args.work_id || !Number.isSafeInteger(current.revision)) throw new Error("Invalid factory record identity");
      } catch (error: any) { if (error.code !== "ENOENT") throw error; }
      // Authorization remains mandatory even when current workspace bytes are unavailable.
      if (current) workspaceRegistration(factory, current.workspace.id, owner);
      let workspace = creationWorkspace ?? current?.workspace!;
      let workspaceState = "current";
      if (current) {
        try {
          workspace = creationWorkspace ?? registeredWorkspace(factory, current.workspace.id, owner);
          if (canonical(current.workspace) !== canonical(workspace)) workspaceState = "stale";
        } catch { workspaceState = "unsupported"; }
      }
      if (operation === "get") {
        if (!current) throw new Error("Factory work item not found");
        const offset = args.page_offset ?? 0, limit = args.page_limit ?? 5;
        if (!Number.isSafeInteger(offset) || (offset as number) < 0 || (offset as number) > 1000000
          || !Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > 20) throw new Error("Invalid history page");
        return { ...publicRecord(current, offset as number, limit as number), workspace_state: workspaceState };
      }
      if (operation === "inspect") {
        if (!current) throw new Error("Factory work item not found");
        const offset = args.page_offset ?? 0, limit = args.page_limit ?? 5;
        if (!Number.isSafeInteger(offset) || (offset as number) < 0 || (offset as number) > 1000000 || !Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > 20) throw new Error("Invalid history page");
        return await inspectWorkflow({ work: current, factory, configHash: hash(configBytes), context,
          store: fs.existsSync(path.join(ownerPath, "blobs")) ? new BlobStore(ownerPath, false) : undefined as any,
          privateBase: home, workers: this.workers,
          assertAdmission: () => {
            if (!fs.readFileSync(configPath).equals(configBytes) || workspaceState !== "current"
              || canonical(registeredWorkspace(factory, current!.workspace.id, owner)) !== canonical(workspace)) throw new Error("Factory workspace changed during inspection");
          }, commit: () => { throw new Error("Factory workflow inspection cannot mutate state"); }, publish: () => { throw new Error("Factory workflow inspection cannot mutate state"); } }, offset as number, limit as number, workspaceState);
      }
      if (operation === "verify") {
        if (!current) throw new Error("Factory work item not found");
        if (typeof args.product_id !== "string" || !UUID.test(args.product_id)) throw new Error("Invalid product UUID");
        if (!current.products.some(product => product.id === args.product_id)) return {
          work_id: current.work_id, product_id: args.product_id, status: "missing", evidence_state: "missing",
          reason: "product-not-bound", quality: "not-assessed", approval: "not-granted",
          continuous_freshness: "not-established", coverage: "explicit-files-only" };
        if (workspaceState !== "current") return { work_id: current.work_id, product_id: args.product_id,
          status: workspaceState, evidence_state: workspaceState, reason: "workspace-registration-or-physical-identity-changed",
          quality: "not-assessed", approval: "not-granted", continuous_freshness: "not-established",
          current_review_ids: [], historical_review_count: current.reviews.length };
        return inspectEvidence(current, args.product_id, new BlobStore(ownerPath, false), home);
      }
      if (operation === "read_blob") {
        if (!current) throw new Error("Factory work item not found");
        const id = args.blob_id;
        if (typeof id !== "string" || !/^[0-9a-f]{64}$/.test(id)) throw new Error("Invalid blob identity");
        const permitted = workflowBlobs(current).includes(id) || current.attempts.some(entry => entry.summary_blob === id) || (current.bhk_observations ?? []).some(entry => entry.detail_blob === id || (entry.receipt_chunks ?? []).includes(id)) || (current.criteria_amendments ?? []).some(entry => entry.previous_criteria_blob === id || entry.reason_blob === id) || (current.review_reopens ?? []).some(entry => entry.reason_blob === id) || current.reviews.some(review => review.rationale_blob === id) || current.products.some(product => product.blob_id === id)
          || current.sources.some(source => source.manifest_blob === id || source.files.some((file: any) => file.blob_id === id));
        if (!permitted) throw new Error("Factory retained blob not bound to this work item");
        const offset = args.offset ?? 0, limit = args.byte_limit ?? 16384;
        if (!Number.isSafeInteger(offset) || (offset as number) < 0 || !Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > 65536) throw new Error("Invalid blob page");
        const bytes = new BlobStore(ownerPath, false).read(id);
        if ((offset as number) > bytes.length) throw new Error("Invalid blob offset");
        const end = Math.min(bytes.length, (offset as number) + (limit as number));
        return { blob_id: id, total_size: bytes.length, offset, next_offset: end, complete: end === bytes.length,
          data_base64: bytes.subarray(offset as number, end).toString("base64") };
      }
      if (workspaceState !== "current") throw new Error("Factory workspace registration or physical identity changed");
      if (typeof args.request_id !== "string" || !UUID.test(args.request_id)) throw new Error("Invalid canonical request UUID");
      const digest = hash(canonical(args));
      if (current) {
        const prior = current.requests.find(request => request.id === args.request_id);
        if (prior) {
          if (prior.sha256 !== digest) throw new Error("Factory request ID reused with different payload");
          return { ...prior.result, replayed: true };
        }
        if (operation === "create") throw new Error("Factory request conflicts with existing creation");
      }
      if (WORKFLOW_OPERATIONS.includes(operation as string)) {
        if (!current) throw new Error("Factory work item not found");
        if (!Number.isSafeInteger(args.expected_revision) || (args.expected_revision as number) < 0) throw new Error("Invalid expected revision");
        if (current.revision !== args.expected_revision) throw new Error("Factory revision conflict");
        return await workflowOperation(operation as string, args, { work: current, factory, context, configHash: hash(configBytes),
          store: new BlobStore(ownerPath, true), privateBase: home, workers: this.workers,
          assertAdmission: () => {
            if (!fs.readFileSync(configPath).equals(configBytes) || canonical(registeredWorkspace(factory, current!.workspace.id, owner)) !== canonical(workspace)) throw new Error("Factory workspace configuration changed during workflow");
          }, commit: result => {
            if (!fs.readFileSync(configPath).equals(configBytes) || canonical(registeredWorkspace(factory, current!.workspace.id, owner)) !== canonical(workspace)) throw new Error("Factory workspace configuration changed before workflow publication");
            current!.revision++; result.revision = current!.revision;
            current!.requests.push({ id: args.request_id as string, sha256: digest, result }); this.publish(file, current!);
          }, publish: () => this.publish(file, current!) });
      }
      if (operation === "observe_bhk") {
        if (!current) throw new Error("Factory work item not found");
        if (!Number.isSafeInteger(args.expected_revision) || (args.expected_revision as number) < 0) throw new Error("Invalid expected revision");
        if (current.revision !== args.expected_revision) throw new Error("Factory revision conflict");
        const bindingId = requireText(args.binding_id, "BHK binding id", 64);
        if (!SLUG.test(bindingId)) throw new Error("Invalid BHK binding id");
        const entry: Record<string, any> = { id: randomUUID(), binding_id: bindingId, status: "indeterminate",
          phase: "pending-before-preflight", collector_started: "unknown", delivery: "not-established",
          provenance: "server-observation", criteria_version: current.criteria_version, review_epoch: current.review_epoch,
          source_version: current.current_source_id ?? null, source_binding_verified: false,
          recorded_at: new Date().toISOString(), submitted_context: { transport: context.transport, permission_role: context.role ?? null } };
        (current.bhk_observations ??= []).push(entry); current.revision++;
        const result: Record<string, any> = { work_id: current.work_id, revision: current.revision,
          observation: { ...entry }, quality: "not-assessed", approval: "not-granted" };
        const request = { id: args.request_id, sha256: digest, result };
        current.requests.push(request);
        // Persist uncertainty before ALL external registration/completion preflight.
        // A crash or lost reply replays this result; it never retries the external action.
        this.publish(file, current);
        const store = new BlobStore(ownerPath, true);
        const binding = factory.bhkBindings && Object.hasOwn(factory.bhkBindings, bindingId) ? factory.bhkBindings[bindingId] : undefined;
        const report = await observeBhk(binding, current, context, ownerPath, () => {
          if (!fs.readFileSync(configPath).equals(configBytes)
            || canonical(registeredWorkspace(factory, current!.workspace.id, owner)) !== canonical(workspace))
            throw new Error("Operator BHK configuration or workspace changed during observation");
        });
        if (Buffer.isBuffer(report.receipt_bytes)) {
          const bytes = report.receipt_bytes as Buffer, chunks: string[] = [];
          for (let offset = 0; offset < bytes.length; offset += 4 * 1024 * 1024)
            chunks.push(await store.put(bytes.subarray(offset, offset + 4 * 1024 * 1024)));
          entry.receipt_chunks = chunks; entry.receipt_sha256 = hash(bytes); entry.receipt_size = bytes.length;
          delete report.receipt_bytes;
        }
        entry.detail_blob = await store.put(Buffer.from(JSON.stringify(report)));
        Object.assign(entry, { status: report.status, phase: report.phase, collector_started: report.collector_started,
          delivery: report.delivery, source_session_identity: report.source_session_identity, finished_at: new Date().toISOString() });
        current.revision++; result.revision = current.revision; result.observation = { ...entry };
        this.publish(file, current);
        return result;
      }
      if (operation === "amend_criteria") {
        if (!current) throw new Error("Factory work item not found");
        if (!Number.isSafeInteger(args.expected_revision) || (args.expected_revision as number) < 0) throw new Error("Invalid expected revision");
        if (current.revision !== args.expected_revision) throw new Error("Factory revision conflict");
        const criteria = parseCriteria(args.criteria);
        const reason = requireText(args.reason, "amendment reason", 8192);
        if (canonical(criteria) === canonical(current.criteria)) throw new Error("Invalid unchanged criteria amendment");
        const store = new BlobStore(ownerPath, true);
        const previous = await store.put(Buffer.from(canonical(current.criteria)));
        const reasonBlob = await store.put(Buffer.from(reason));
        const entry = { from_version: current.criteria_version, to_version: current.criteria_version + 1,
          previous_criteria_blob: previous, reason_blob: reasonBlob, recorded_at: new Date().toISOString(),
          request_id: args.request_id, from_epoch: current.review_epoch, to_epoch: current.review_epoch + 1 };
        (current.criteria_amendments ??= []).push(entry); current.criteria = criteria;
        current.criteria_version++; current.review_epoch++; current.revision++;
        const result = { work_id: current.work_id, revision: current.revision, criteria_version: current.criteria_version,
          review_epoch: current.review_epoch, amendment: entry, quality: "not-assessed", approval: "not-granted" };
        current.requests.push({ id: args.request_id, sha256: digest, result }); this.publish(file, current); return result;
      }
      if (operation === "reopen_review") {
        if (!current) throw new Error("Factory work item not found");
        if (!Number.isSafeInteger(args.expected_revision) || (args.expected_revision as number) < 0) throw new Error("Invalid expected revision");
        if (current.revision !== args.expected_revision) throw new Error("Factory revision conflict");
        const reason = requireText(args.reason, "reopen reason", 8192);
        const reasonBlob = await new BlobStore(ownerPath, true).put(Buffer.from(reason));
        const entry = { from_epoch: current.review_epoch, to_epoch: current.review_epoch + 1,
          reason_blob: reasonBlob, recorded_at: new Date().toISOString(), request_id: args.request_id };
        (current.review_reopens ??= []).push(entry); current.review_epoch++; current.revision++;
        const result = { work_id: current.work_id, revision: current.revision, review_epoch: current.review_epoch,
          reopen: entry, quality: "not-assessed", approval: "not-granted" };
        current.requests.push({ id: args.request_id, sha256: digest, result }); this.publish(file, current); return result;
      }
      if (operation === "record_review") {
        if (!current) throw new Error("Factory work item not found");
        if (!Number.isSafeInteger(args.expected_revision) || (args.expected_revision as number) < 0) throw new Error("Invalid expected revision");
        if (current.revision !== args.expected_revision) throw new Error("Factory revision conflict");
        const binding = args.binding;
        if (!binding || typeof binding !== "object" || Array.isArray(binding)) throw new Error("Invalid review binding");
        const productId = (binding as Record<string, unknown>).product_id;
        if (typeof productId !== "string" || !UUID.test(productId)) throw new Error("Invalid bound product UUID");
        const store = new BlobStore(ownerPath, false);
        const inspection = inspectEvidence(current, productId, store, home);
        if (inspection.evidence_state !== "observed") throw new Error("Factory review target is stale, foreign or unavailable");
        if (canonical(binding) !== canonical(inspection.binding)) throw new Error("Factory review binding mismatch");
        const ids = args.criteria_ids;
        if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length
          || ids.some(id => typeof id !== "string" || !current!.criteria.some(criterion => criterion.id === id))) throw new Error("Invalid review criteria");
        if (!["satisfactory", "needs-work", "rejected"].includes(args.verdict as string)) throw new Error("Invalid review verdict");
        const reviewer = requireText(args.reviewer, "asserted reviewer label", 256);
        const rationale = requireText(args.rationale, "review rationale", 16384);
        const rationaleBlob = await store.put(Buffer.from(rationale));
        const review = { id: randomUUID(), binding: inspection.binding, criteria_ids: ids, reviewer,
          verdict: args.verdict, rationale_blob: rationaleBlob, provenance: "caller-assertion",
          identity_verified: false, independence_verified: false, recorded_at: new Date().toISOString(),
          submitted_context: { transport: context.transport, permission_role: context.role ?? null } };
        current.reviews.push(review); current.revision++;
        const result = { work_id: current.work_id, revision: current.revision, review, quality: "not-assessed", approval: "not-granted" };
        current.requests.push({ id: args.request_id, sha256: digest, result }); this.publish(file, current); return result;
      }
      if (operation === "capture_source" || operation === "capture_artifact") {
        if (!current) throw new Error("Factory work item not found");
        if (!Number.isSafeInteger(args.expected_revision) || (args.expected_revision as number) < 0) throw new Error("Invalid expected revision");
        if (current.revision !== args.expected_revision) throw new Error("Factory revision conflict");
        const pathKey = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;
        const artifactPath = operation === "capture_artifact" ? requireText(args.path, "artifact path", 4096).replace(/\\/g, "/") : undefined;
        const sourceRef = operation === "capture_artifact" ? current.sources.find(source => source.id === args.source_version) : undefined;
        if (operation === "capture_artifact" && (!sourceRef || args.source_version !== current.current_source_id)) throw new Error("Factory capture requires the current bound source version");
        const paths = operation === "capture_source" ? args.paths
          : [...sourceRef.files.map((file: any) => file.path), ...(sourceRef.files.some((file: any) => pathKey(file.path) === pathKey(artifactPath!)) ? [] : [artifactPath])];
        if (!Array.isArray(paths) || !paths.length || paths.some(value => typeof value !== "string")
          || (operation === "capture_source" && paths.length > 128)) throw new Error("Invalid capture paths");
        const observed = captureFiles(workspace.root, paths as string[], 4 * 1024 * 1024,
          [captureFiles(home, []).rootPath], operation === "capture_source" ? 16 * 1024 * 1024 : 20 * 1024 * 1024);
        if (observed.rootIdentity !== workspace.physical) throw new Error("Factory workspace identity changed during capture");
        if (sourceRef) {
          for (const expected of sourceRef.files) {
            const actual = observed.files.find(file => pathKey(file.path) === pathKey(expected.path));
            if (!actual || actual.sha256 !== expected.sha256 || actual.identity !== expected.identity || actual.stamp !== expected.stamp)
              throw new Error("Factory capture source changed; capture the current source first");
          }
        }
        const captured = { ...observed, files: operation === "capture_source" ? observed.files
          : observed.files.filter(file => pathKey(file.path) === pathKey(artifactPath!)) };
        if (!captured.files.length) throw new Error("Factory capture artifact unavailable");
        const store = new BlobStore(ownerPath, true);
        const files = [];
        for (const file of captured.files) files.push({ path: file.path, sha256: file.sha256, size: file.bytes.length,
          identity: file.identity, stamp: file.stamp, blob_id: await store.put(file.bytes) });
        let result: Record<string, unknown>;
        if (operation === "capture_source") {
          const manifest = { version: 1, owner, work_id: current.work_id, workspace: current.workspace,
            coverage: "explicit-files-only", files: files.sort((a, b) => compareStrings(a.path, b.path)) };
          const id = hash(canonical(manifest));
          const manifestBlob = await store.put(Buffer.from(canonical(manifest)));
          if (current.current_source_id && current.current_source_id !== id) current.review_epoch++;
          current.current_source_id = id;
          if (!current.sources.some(source => source.id === id)) current.sources.push({ id, manifest_blob: manifestBlob,
            files, workspace_binding: { id: workspace.id, generation: workspace.generation, identity: workspace.physical }, coverage: "explicit-files-only", captured_at: new Date().toISOString() });
          current.revision++;
          result = { work_id: current.work_id, revision: current.revision, source_version: id,
            manifest_blob: manifestBlob, coverage: "explicit-files-only", file_count: files.length, review_epoch: current.review_epoch };
        } else {
          const productId = args.product_id === undefined ? randomUUID() : args.product_id;
          if (typeof productId !== "string" || !UUID.test(productId)) throw new Error("Invalid product UUID");
          const versions = current.products.filter(product => product.id === productId);
          if (args.product_id !== undefined && !versions.length) throw new Error("Factory capture product not bound to this work item");
          const file = files[0];
          const product = { ...file, id: productId, version: versions.length + 1, source_version: args.source_version,
            workspace_binding: { id: workspace.id, generation: workspace.generation, identity: workspace.physical },
            captured_at: new Date().toISOString(), criteria_version: current.criteria_version, review_epoch: current.review_epoch };
          current.products.push(product); current.revision++;
          result = { work_id: current.work_id, revision: current.revision, product, review_binding: reviewBinding(current, product) };
        }
        current.requests.push({ id: args.request_id, sha256: digest, result });
        this.publish(file, current);
        return result;
      }
      if (operation === "record_attempt") {
        if (!current) throw new Error("Factory work item not found");
        if (!Number.isSafeInteger(args.expected_revision) || (args.expected_revision as number) < 0) throw new Error("Invalid expected revision");
        if (current.revision !== args.expected_revision) throw new Error("Factory revision conflict");
        const input = args.attempt;
        if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid attempt");
        const attempt = input as Record<string, unknown>;
        exactKeys(attempt, ["status", "summary"]);
        if (!["started", "failed", "interrupted", "completed"].includes(attempt.status as string)) throw new Error("Invalid attempt status");
        const summary = requireText(attempt.summary, "attempt summary", 8192);
        const summaryBlob = await new BlobStore(ownerPath, true).put(Buffer.from(summary));
        const preview = Array.from(summary).slice(0, 256).join("");
        const entry = { id: randomUUID(), status: attempt.status,
          summary: preview, summary_complete: preview === summary, summary_blob: summaryBlob,
          summary_bytes: Buffer.byteLength(summary), provenance: "caller-assertion",
          criteria_version: current.criteria_version, review_epoch: current.review_epoch,
          recorded_at: new Date().toISOString(),
          submitted_context: { transport: context.transport, permission_role: context.role ?? null } };
        current.attempts.push(entry); current.revision++;
        const result = { work_id: current.work_id, revision: current.revision, attempt: entry,
          quality: "not-assessed", approval: "not-granted" };
        current.requests.push({ id: args.request_id, sha256: digest, result });
        this.publish(file, current);
        return result;
      }
      const title = requireText(args.title, "work title");
      const criteria = parseCriteria(args.criteria);
      const record: Stored = { version: 1, owner, work_id: args.work_id, revision: 0, title, workspace, criteria,
        criteria_version: 1, review_epoch: 0, requests: [], attempts: [], products: [], sources: [], reviews: [], created_at: new Date().toISOString() };
      const result = publicRecord(record);
      record.requests.push({ id: args.request_id, sha256: digest, result });
      this.publish(file, record);
      return result;
    } finally { await release(); }
  }
  private publish(file: string, record: Stored): void {
    for (const entries of [record.attempts, record.products, record.sources.map(({ files, ...metadata }) => metadata),
      record.reviews, record.review_reopens ?? [], record.criteria_amendments ?? [], record.bhk_observations ?? [], record.packets ?? [], record.dispatches ?? [], record.checkpoints ?? []]) {
      if (entries.some(entry => Buffer.byteLength(JSON.stringify(entry)) > 16384))
        throw new Error("Factory work item metadata exceeds readable page capacity");
    }
    const bytes = Buffer.from(JSON.stringify(record) + "\n");
    if (bytes.length > 16 * 1024 * 1024) throw new Error("Factory work item capacity exceeded; preserve and inspect records");
    // fsync the file, rename (win32 transient EPERM/EBUSY retried), then fsync the directory on POSIX only.
    // Windows guarantees here are process-crash recovery, not power-loss durability.
    atomicReplaceSync(file, bytes, { mode: 0o600, fsync: true, tmpPath: file + "." + randomUUID() + ".pending" });
  }
}
