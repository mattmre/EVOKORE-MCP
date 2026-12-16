import fs from "node:fs";
import path from "node:path";
import { bhkBoundary } from "./bhkBoundary";

/** Invoke the existing BHK adapter only from a trusted operator binding.
 * A source-session label configured by the operator is not authenticated authorship.
 */
export async function observeBhk(binding: any, work: any, context: { transport: string },
  sessionsDirectory: string, assertUnchanged: () => void): Promise<Record<string, any>> {
  const report: Record<string, any> = { status: "failed", phase: "policy", collector_started: false,
    delivery: "not-established", source_session_identity: "operator-configured-unverified",
    source_binding_verified: false, quality: "not-assessed", approval: "not-granted",
    bhk_boundary: bhkBoundary(), official_review_receipt: false, native_host_accepted: false };
  try {
    const allowed = ["workId", "workspaceId", "workspaceGeneration", "transports", "root", "repo",
      "declaration", "sourceFormat", "network", "transcript", "sourceSessionId", "requireVerifiedSourceSession", "contract"];
    if (!binding || typeof binding !== "object" || Array.isArray(binding)
      || Object.keys(binding).some(key => !allowed.includes(key))
      || binding.workId !== work.work_id || binding.workspaceId !== work.workspace.id
      || binding.workspaceGeneration !== work.workspace.generation
      || !Array.isArray(binding.transports) || !binding.transports.includes(context.transport)
      || binding.transports.some((value: unknown) => !["stdio", "http"].includes(value as string)))
      throw new Error("Operator BHK binding unavailable for this work, workspace or transport");
    if (binding.contract !== undefined && binding.contract !== "legacy-tilldone-v1") {
      report.status = "unsupported"; report.phase = "contract";
      throw new Error("Requested BHK contract has no verified native adapter; legacy receipts cannot stand in for official v4 review");
    }
    if (binding.network !== "deny" || binding.requireVerifiedSourceSession === true) {
      report.status = "unsupported";
      throw new Error(binding.network !== "deny" ? "Network-enabled BHK observation is not supported by this local tool"
        : "Authenticated source transcript session identity is not available");
    }
    for (const key of ["root", "repo", "declaration", "transcript"]) {
      if (typeof binding[key] !== "string" || binding[key].length > 4096 || !path.isAbsolute(binding[key]))
        throw new Error("Invalid absolute operator BHK path");
    }
    if (typeof binding.sourceSessionId !== "string" || !binding.sourceSessionId.trim()
      || binding.sourceSessionId.length > 256 || [...binding.sourceSessionId].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127))
      throw new Error("Invalid operator source-session label");
    if (fs.realpathSync(binding.repo) !== work.workspace.root) throw new Error("Operator BHK repository differs from registered workspace");
    const adapter = require(path.resolve(__dirname, "../../scripts/tilldone-bhk.js"));
    report.phase = "register";
    const registered = adapter.register({ root: binding.root, repo: binding.repo, declaration: binding.declaration,
      sourceFormat: binding.sourceFormat, network: binding.network }, work.work_id, binding.sourceSessionId);
    report.registered_binding = registered;
    assertUnchanged();
    report.phase = "complete";
    // The adapter can fail before spawning. Without a receipt we cannot assert whether it started.
    report.collector_started = "unknown";
    const result = await adapter.complete({ id: work.work_id, bhk: registered }, binding.sourceSessionId,
      binding.transcript, sessionsDirectory, assertUnchanged);
    report.receipt = result;
    // The complete BHK receipt is retained through chunked blobs by the caller.
    report.receipt_bytes = adapter.readBounded(result.path, 16 * 1024 * 1024);
    report.status = "delivery-criterion-pass"; report.delivery = "observed"; report.collector_started = true;
  } catch (error: any) {
    report.error = { name: String(error?.name ?? "Error"), code: typeof error?.code === "string" ? error.code : null,
      message: String(error?.message ?? "BHK observation failed") };
    // If complete retained a failure receipt, preserve its full bytes as well.
    const match = /; retained failure (.+) sha256=([a-f0-9]{64})$/.exec(report.error.message);
    if (match) {
      try {
        const adapter = require(path.resolve(__dirname, "../../scripts/tilldone-bhk.js"));
        const bytes = adapter.readBounded(match[1], 16 * 1024 * 1024);
        if (adapter.hash(bytes) !== match[2]) throw new Error("BHK failure receipt digest mismatch");
        report.receipt_bytes = bytes;
      } catch (retention: any) { report.receipt_retention_error = String(retention?.message ?? retention); }
    }
  }
  return report;
}
