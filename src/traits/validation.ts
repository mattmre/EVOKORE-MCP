import { createHash } from "node:crypto";
import type { TraitDefinition, TraitScope, TraitPolicy, TraitBindings } from "./contracts";

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export const HASH = /^[0-9a-f]{64}$/;
/** Locale-independent string order (UTF-16 code units, the same order as the default Array.sort and canonical()). Anything that is hashed or persisted must sort with this, never a locale-aware comparison, whose result follows the process locale. */
export const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
export const hash = (value: string | Buffer): string => createHash("sha256").update(value).digest("hex");
export function canonical(value: any): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
  return JSON.stringify(value);
}
export function object(value: unknown, allowed: string[], required = allowed): Record<string, any> {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new Error("Invalid trait object");
  const record = value as Record<string, any>;
  if (Object.keys(record).some(key => !allowed.includes(key)) || required.some(key => !Object.hasOwn(record, key)))
    throw new Error("Invalid trait schema fields");
  return record;
}
export function text(value: unknown, max = 4096): string {
  if (typeof value !== "string" || !value.trim() || value.length > max
    || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)
    || Buffer.from(value).toString("utf8") !== value) throw new Error("Invalid trait text");
  return value;
}
export function identifier(value: unknown): string {
  const result = text(value, 96);
  if (!ID.test(result)) throw new Error("Invalid trait identifier");
  return result;
}
export function uuid(value: unknown): string {
  if (typeof value !== "string" || !UUID.test(value)) throw new Error("Invalid trait record UUID");
  return value;
}
export function sha(value: unknown): string {
  if (typeof value !== "string" || !HASH.test(value)) throw new Error("Invalid trait hash");
  return value;
}
export function integer(value: unknown, min: number, max: number): number {
  if (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max) throw new Error("Invalid trait numeric limit");
  return value as number;
}
export function strings(value: unknown, maxItems = 64, maxLength = 256, nonempty = true): string[] {
  if (!Array.isArray(value) || value.length > maxItems || (nonempty && !value.length)) throw new Error("Invalid trait list");
  const result = value.map(item => text(item, maxLength));
  if (new Set(result).size !== result.length) throw new Error("Invalid duplicate trait list member");
  return result;
}
export function parseScope(value: unknown): TraitScope {
  const scope = object(value, ["work_style", "phase", "artifact_type", "language", "skill", "persona", "hook", "workspace_id", "work_id", "source_version"], []);
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(scope)) result[key] = key === "work_id" ? uuid(item) : key === "source_version" ? sha(item) : text(item, 512);
  if (result.work_style) identifier(result.work_style);
  return result;
}
export function parseProvenance(value: unknown): TraitDefinition["provenance"] {
  const provenance = object(value, ["kind", "references"]);
  if (!["skill-derived", "persona-derived", "native-authored"].includes(provenance.kind)
    || !Array.isArray(provenance.references) || !provenance.references.length || provenance.references.length > 16)
    throw new Error("Invalid trait provenance");
  const references = provenance.references.map((item: unknown) => {
    const ref = object(item, ["path", "sha256", "revision", "section"]);
    const sourcePath = text(ref.path, 1024);
    if (sourcePath.startsWith("/") || sourcePath.includes("\\") || sourcePath.includes(":")
      || sourcePath.split("/").some(part => !part || part === "." || part === "..")) throw new Error("Invalid trait provenance path");
    if (typeof ref.revision !== "string" || !/^[0-9a-f]{40}$/.test(ref.revision)) throw new Error("Invalid trait provenance revision");
    return { path: sourcePath, sha256: sha(ref.sha256), revision: ref.revision, section: text(ref.section, 512) };
  });
  if (new Set(references.map((ref: any) => canonical(ref))).size !== references.length) throw new Error("Invalid duplicate trait provenance");
  return { kind: provenance.kind, references };
}
export function parseDefinition(value: unknown): TraitDefinition {
  const def = object(value, ["id", "version", "name", "work_style", "subject", "requirement", "purpose", "applicability", "status", "authority", "conflicts_with", "provenance"]);
  const applicability = object(def.applicability, ["phases", "artifact_types", "languages", "excluded_artifact_types", "conditions", "exceptions"], ["phases", "artifact_types"]);
  const provenance = parseProvenance(def.provenance);
  if (def.status !== "pilot" || def.authority !== "advisory") throw new Error("Invalid trait authority");
  const result: TraitDefinition = { id: identifier(def.id), version: integer(def.version, 1, 1000000),
    name: text(def.name, 256), work_style: identifier(def.work_style), subject: text(def.subject, 1024),
    requirement: text(def.requirement, 16384), purpose: text(def.purpose, 4096),
    applicability: { phases: strings(applicability.phases), artifact_types: strings(applicability.artifact_types) },
    status: "pilot", authority: "advisory", conflicts_with: strings(def.conflicts_with, 64, 96, false).map(identifier),
    provenance };
  for (const key of ["languages", "excluded_artifact_types"] as const) if (Object.hasOwn(applicability, key)) result.applicability[key] = strings(applicability[key], 64, 256, false);
  if (Object.hasOwn(applicability, "conditions")) result.applicability.conditions = text(applicability.conditions, 4096);
  if (Object.hasOwn(applicability, "exceptions")) result.applicability.exceptions = strings(applicability.exceptions, 32, 4096, false);
  if (result.conflicts_with.includes(result.id)) throw new Error("Invalid self-conflicting trait");
  return result;
}
export function parsePolicy(value: unknown): TraitPolicy {
  const policy = object(value, ["version", "selection", "inspection", "protected"]);
  const selection = object(policy.selection, ["enabled_by_default", "max_traits", "max_context_bytes"]);
  const inspection = object(policy.inspection, ["automatic", "max_rounds", "max_delegates", "evaluation_role"]);
  const protectedFields = object(policy.protected, ["panel_depth", "native_roles", "permissions", "gate_l"]);
  if (policy.version !== 1 || selection.enabled_by_default !== false || inspection.automatic !== false
    || !["review", "verify"].includes(inspection.evaluation_role) || Object.values(protectedFields).some(item => item !== true)) throw new Error("Invalid trait protected policy");
  return { version: 1, selection: { enabled_by_default: false, max_traits: integer(selection.max_traits, 1, 32), max_context_bytes: integer(selection.max_context_bytes, 1, 65536) },
    inspection: { automatic: false, max_rounds: integer(inspection.max_rounds, 0, 2), max_delegates: integer(inspection.max_delegates, 0, 1), evaluation_role: inspection.evaluation_role },
    protected: { panel_depth: true, native_roles: true, permissions: true, gate_l: true } };
}
export function parseBindings(value: unknown): TraitBindings {
  const bindings = object(value, ["version", "work_styles", "skills", "personas", "hooks"]);
  if (bindings.version !== 1) throw new Error("Invalid trait bindings version");
  const maps: Record<string, any> = {};
  for (const name of ["work_styles", "skills", "personas", "hooks"]) {
    const input = bindings[name];
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length > 256) throw new Error("Invalid trait bindings");
    const output: Record<string, any> = Object.create(null);
    for (const [key, item] of Object.entries(input)) {
      text(key, 1024);
      if (["__proto__", "constructor", "prototype"].includes(key)) throw new Error("Invalid trait binding key");
      if (name === "work_styles") identifier(key);
      if (name === "hooks") {
        const hook = object(item, ["enabled", "traits"]);
        if (hook.enabled !== false) throw new Error("Invalid enabled trait hook recipe");
        output[key] = { enabled: false, traits: strings(hook.traits, 64, 96).map(identifier) };
      } else output[key] = strings(item, 256, 96).map(identifier);
    }
    maps[name] = output;
  }
  return { version: 1, work_styles: maps.work_styles, skills: maps.skills, personas: maps.personas, hooks: maps.hooks };
}
