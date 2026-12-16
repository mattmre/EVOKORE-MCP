import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";

export interface RequestAuthorization {
  readonly role: string | null;
  readonly tenantId: string | null;
}

/** Internal request context; the HTTP router creates it after authentication. */
export function requestAuthInfo(role: string | null, tenantId: string | null): AuthInfo {
  return Object.freeze({
    token: "",
    clientId: tenantId ?? "single-operator",
    scopes: [],
    extra: Object.freeze({ evokoreRequestAuthorization: Object.freeze({ role, tenantId }) }),
  });
}

export function requestAuthorization(authInfo?: AuthInfo): RequestAuthorization | undefined {
  const value = authInfo?.extra?.evokoreRequestAuthorization;
  if (!value || typeof value !== "object") return undefined;
  const context = value as Partial<RequestAuthorization>;
  if (context.role !== null && typeof context.role !== "string") return undefined;
  if (context.tenantId !== null && typeof context.tenantId !== "string") return undefined;
  return context as RequestAuthorization;
}
