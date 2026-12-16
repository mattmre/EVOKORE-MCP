import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { workspaceIdentity } from "../factory/capture";
import type { TraitScope } from "./contracts";
import { readCatalogFile, exclusion, contextText, type TraitCatalog, type CatalogTrait } from "./catalog";
import { currentAdmission, type Admission } from "./state";
import { canonical, hash, identifier, integer, object, parseDefinition, parseScope, sha, strings, text, uuid } from "./validation";

export function profileIds(value: unknown): string[] { return value === undefined ? [] : strings(value, 4, 96, false).map(identifier); }
/** Only operator-registered roots are read. Tool arguments never carry filesystem paths. */
export function scopedCatalog(base: TraitCatalog, ids: string[], scope: TraitScope, admitted: Admission): TraitCatalog & { profile_candidates: string[]; profiles: any[] } {
  if (!ids.length) return { ...base, profile_candidates: [], profiles: [] };
  const config = admitted.configBytes ? JSON.parse(admitted.configBytes.toString("utf8")) : {};
  const workspaceId = identifier(scope.workspace_id), workspace = config.factory?.workspaces?.[workspaceId];
  if (!workspace || workspace.owner !== admitted.owner || !path.isAbsolute(workspace.root)) throw new Error("Trait profile workspace unavailable");
  const physical = workspaceIdentity(fs.realpathSync(workspace.root));
  text(workspace.generation, 128); uuid(scope.work_id); sha(scope.source_version);
  const traits = new Map(base.traits), profiles: any[] = [], candidates: string[] = [];
  for (const id of ids) {
    const registry = config.traits?.profiles;
    const registration = registry && Object.hasOwn(registry, id) ? registry[id] : undefined;
    if (!registration || registration.owner !== admitted.owner || !["repo", "developer"].includes(registration.kind)
      || !Array.isArray(registration.workspaces) || !registration.workspaces.includes(workspaceId)
      || !path.isAbsolute(registration.root) || (registration.kind === "repo" && registration.workspaces.length !== 1)) throw new Error("Trait profile unavailable for owner/workspace");
    const root = registration.root, generation = text(registration.generation, 128);
    const bytes = readCatalogFile(root, "profile.json");
    const doc = YAML.parseDocument(bytes.toString("utf8"), { uniqueKeys: true });
    if (doc.errors.length || doc.warnings.length) throw new Error("Invalid trait profile JSON");
    const manifest = object(JSON.parse(bytes.toString("utf8")), ["version", "id", "revision", "scope", "trait_ids", "definitions"]);
    if (manifest.version !== 1 || manifest.id !== id) throw new Error("Invalid trait profile identity");
    integer(manifest.revision, 1, 1000000);
    const filters = parseScope(manifest.scope);
    if (Object.keys(filters).some(k => ["workspace_id", "source_version", "work_id", "hook"].includes(k))) throw new Error("Invalid trait profile filter");
    for (const [key, value] of Object.entries(filters)) if ((scope as any)[key] !== value) throw new Error("Trait profile scope mismatch");
    const files = [{ path: "profile.json", sha256: hash(bytes) }];
    for (const file of strings(manifest.definitions, 16, 256, false)) {
      if (!/^definitions\/[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*\/TRAIT\.md$/.test(file)) throw new Error("Invalid trait profile definition path");
      const raw = readCatalogFile(root, file), match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw.toString("utf8"));
      if (!match) throw new Error("Invalid trait profile frontmatter");
      const yaml = YAML.parseDocument(match[1], { uniqueKeys: true });
      if (yaml.errors.length || yaml.warnings.length || /(?:^|\s)[&*!][A-Za-z]/m.test(match[1])) throw new Error("Invalid trait profile YAML");
      const definition = parseDefinition(yaml.toJS({ maxAliasCount: 0 }));
      if (file !== `definitions/${definition.work_style}/${definition.id}/TRAIT.md` || traits.has(definition.id)) throw new Error("Trait profile cannot shadow an existing trait");
      const sha256 = hash(raw); traits.set(definition.id, { definition, sha256, path: `profile:${id}/${file}` }); files.push({ path: file, sha256 });
    }
    const selected = strings(manifest.trait_ids, 16, 96, false).map(identifier);
    for (const traitId of selected) {
      const trait = traits.get(traitId);
      if (!trait) throw new Error("Trait profile references unknown trait");
      if (!candidates.includes(traitId)) candidates.push(traitId);
    }
    profiles.push({ id, kind: registration.kind, revision: manifest.revision, generation, workspace_id: workspaceId,
      workspace_generation: workspace.generation, workspace_physical: physical, sha256: hash(canonical(files)), trait_ids: selected });
  }
  for (const entry of traits.values()) for (const conflict of entry.definition.conflicts_with) if (!traits.has(conflict)) throw new Error("Invalid trait profile conflict reference");
  currentAdmission(admitted);
  return { ...base, traits, sha256: hash(canonical({ base: base.sha256, profiles })), profile_candidates: candidates, profiles };
}
export function compatible(entries: CatalogTrait[], scope: TraitScope, catalog: TraitCatalog): { selected: CatalogTrait[]; excluded: any[]; context: string } {
  const selected: CatalogTrait[] = [], excluded: any[] = [];
  for (const entry of entries) { const reason = exclusion(entry.definition, scope); if (reason) excluded.push({ id: entry.definition.id, reason }); else selected.push(entry); }
  const ids = new Set(selected.map(x => x.definition.id));
  if (selected.some(x => x.definition.conflicts_with.some(id => ids.has(id)))) throw new Error("Trait selection contains conflicting traits");
  const context = contextText(selected);
  if (selected.length > catalog.policy.selection.max_traits || Buffer.byteLength(context) > catalog.policy.selection.max_context_bytes) throw new Error("Trait selection exceeds configured count/context budget");
  return { selected, excluded, context };
}
