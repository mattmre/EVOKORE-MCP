import { captureFiles } from "./capture";
import { BlobStore } from "./BlobStore";

function canonical(value: any): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
  return JSON.stringify(value);
}
export function reviewBinding(work: any, product: any): Record<string, unknown> {
  return { owner: work.owner, work_id: work.work_id, workspace_id: product.workspace_binding.id,
    workspace_generation: product.workspace_binding.generation, workspace_identity: product.workspace_binding.identity,
    product_id: product.id, product_version: product.version, product_sha256: product.sha256,
    source_version: product.source_version, criteria_version: work.criteria_version, review_epoch: work.review_epoch };
}
/** Point-in-time evidence inspection, never task-quality or approval adjudication. */
export function inspectEvidence(work: any, productId: string, store: BlobStore, privateBase: string): Record<string, any> {
  const product = work.products.filter((entry: any) => entry.id === productId).at(-1);
  const base: Record<string, any> = { work_id: work.work_id, product_id: productId, quality: "not-assessed",
    approval: "not-granted", continuous_freshness: "not-established", coverage: "explicit-files-only" };
  if (!product) return { ...base, status: "missing", evidence_state: "missing", reason: "product-not-bound" };
  const binding = reviewBinding(work, product);
  const response = (status: string, reason: string) => ({ ...base, binding, status, evidence_state: status, reason });
  const source = work.sources.find((entry: any) => entry.id === product.source_version);
  if (!source) return response("missing", "bound-source-not-retained");
  const workspace = { id: work.workspace.id, generation: work.workspace.generation, identity: work.workspace.physical };
  if (canonical(product.workspace_binding) !== canonical(workspace) || canonical(source.workspace_binding) !== canonical(workspace)
    || work.current_source_id !== product.source_version) return response("stale", "source-or-workspace-binding-changed");
  try {
    if (source.manifest_blob !== source.id) return response("contradictory", "source-manifest-binding-invalid");
    const manifest = JSON.parse(store.read(source.manifest_blob).toString("utf8"));
    if (manifest.version !== 1 || manifest.owner !== work.owner || manifest.work_id !== work.work_id
      || manifest.coverage !== "explicit-files-only" || canonical(manifest.workspace) !== canonical(work.workspace)
      || canonical(manifest.files) !== canonical(source.files)) return response("contradictory", "retained-source-context-invalid");
    for (const file of source.files) {
      if (file.blob_id !== file.sha256 || store.read(file.blob_id).length !== file.size)
        return response("contradictory", "retained-source-bytes-invalid");
    }
    if (product.blob_id !== product.sha256 || store.read(product.blob_id).length !== product.size)
      return response("contradictory", "retained-product-bytes-invalid");
  } catch (error: any) { return response(error?.code === "ENOENT" ? "missing" : "contradictory", "retained-evidence-unavailable-or-invalid"); }
  try {
    const key = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;
    const names = source.files.map((entry: any) => entry.path);
    if (!names.some((name: string) => key(name) === key(product.path))) names.push(product.path);
    const live = captureFiles(work.workspace.root, names, 4 * 1024 * 1024,
      [captureFiles(privateBase, []).rootPath], 20 * 1024 * 1024);
    if (live.rootIdentity !== work.workspace.physical) return response("stale", "physical-workspace-changed");
    for (const expected of [...source.files, product]) {
      const current = live.files.find(entry => key(entry.path) === key(expected.path));
      if (!current || current.sha256 !== expected.sha256 || current.identity !== expected.identity || current.stamp !== expected.stamp)
        return response("stale", "current-source-or-product-bytes-changed");
    }
  } catch (error: any) {
    return { ...response("unsupported", "live-inputs-unavailable-or-unsafe"),
      detail: typeof error?.message === "string" && error.message.startsWith("Factory capture refused:") ? error.message : "Native observation unavailable" };
  }
  const current = work.reviews.filter((review: any) => canonical(review.binding) === canonical(binding));
  const criteria = work.criteria.map((criterion: any) => criterion.id);
  const byCriterion = new Map<string, Set<string>>(criteria.map((id: string) => [id, new Set<string>()]));
  for (const review of current) {
    if (review.identity_verified !== false || review.independence_verified !== false || review.provenance !== "caller-assertion"
      || !["satisfactory", "needs-work", "rejected"].includes(review.verdict) || !Array.isArray(review.criteria_ids)
      || !review.criteria_ids.length || new Set(review.criteria_ids).size !== review.criteria_ids.length
      || typeof review.reviewer !== "string" || !review.reviewer.trim() || review.reviewer.length > 256
      || typeof review.rationale_blob !== "string" || !/^[a-f0-9]{64}$/.test(review.rationale_blob))
      return response("contradictory", "retained-review-assertion-invalid");
    try {
      const rationale = store.read(review.rationale_blob);
      const text = new TextDecoder("utf-8", { fatal: true }).decode(rationale);
      if (rationale.length > 65536 || text.length > 16384 || !text.trim() || text.includes(String.fromCharCode(0)))
        return response("contradictory", "retained-review-rationale-invalid");
    } catch (error: any) {
      return response(error?.code === "ENOENT" ? "missing" : "contradictory", "retained-review-rationale-unavailable-or-invalid");
    }
    for (const id of review.criteria_ids) {
      const values = byCriterion.get(id);
      if (!values) return response("contradictory", "retained-review-criterion-invalid");
      values.add(review.verdict === "satisfactory" ? "positive" : "negative");
    }
  }
  const uncovered = criteria.filter((id: string) => byCriterion.get(id)!.size === 0);
  const conflicts = criteria.filter((id: string) => byCriterion.get(id)!.size > 1);
  const negative = current.some((entry: any) => entry.verdict !== "satisfactory");
  return { ...base, binding, evidence_state: "observed",
    status: conflicts.length ? "contradictory" : uncovered.length ? (work.reviews.length ? "stale" : "missing") : "observed",
    review_status: conflicts.length ? "contradictory" : uncovered.length ? "partial-or-missing" : negative ? "needs-work" : "asserted-satisfactory",
    uncovered_criteria: uncovered, conflicting_criteria: conflicts, has_unresolved_findings: negative || !!uncovered.length,
    current_review_ids: current.map((entry: any) => entry.id), historical_review_count: work.reviews.length - current.length,
    file_count: source.files.length };
}
