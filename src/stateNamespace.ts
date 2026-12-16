import { createHash } from "node:crypto";

/** Internal storage key; caller labels never select another owner's namespace. */
export function namespacedSessionId(namespace: string | undefined, sessionId: string): string {
  return namespace === undefined ? sessionId : "http-" + createHash("sha256")
    .update(JSON.stringify(["evokore-state-v1", namespace, sessionId])).digest("hex");
}

export function httpStateOwner(tenantId: string | null, sessionId: string): string {
  if (!sessionId) throw new Error("HTTP state requires an authenticated session");
  return createHash("sha256").update(JSON.stringify([
    "evokore-owner-v1", tenantId === null ? "session" : "tenant", tenantId ?? sessionId,
  ])).digest("hex");
}
