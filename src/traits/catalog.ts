import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { BIGINT, sameFileId } from "../fileIdentity";
import type { TraitDefinition, TraitPolicy, TraitBindings, TraitScope } from "./contracts";
import { canonical, compareStrings, hash, identifier, parseDefinition, parsePolicy, parseBindings } from "./validation";

export interface CatalogTrait { definition: TraitDefinition; sha256: string; path: string; }
export interface TraitCatalog { traits: Map<string, CatalogTrait>; policy: TraitPolicy; bindings: TraitBindings; sha256: string; }
const ROOT_FILES = new Set(["README.md", "schema.json", "policy.json", "bindings.json", "catalog.json", "manifest.json", "PROVENANCE.md", "METRICS.md", "BHK-INTEGRATION.md"]);
const samePath = (a: string, b: string) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;

/** Reject links and escapes before opening any catalog file. No caller path is used. */
export function regularPath(root: string, relative: string, directory = false): string {
  const resolvedRoot = path.resolve(root), target = path.resolve(root, relative);
  if (!samePath(fs.realpathSync(resolvedRoot), resolvedRoot)) throw new Error("Invalid trait catalog root identity");
  const rootStat = fs.lstatSync(resolvedRoot);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error("Invalid trait catalog root");
  const rel = path.relative(resolvedRoot, target);
  if (!rel || rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) throw new Error("Invalid trait catalog path");
  let current = resolvedRoot;
  const parts = rel.split(path.sep);
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i]);
    const stat = fs.lstatSync(current), isDirectory = i < parts.length - 1 || directory;
    if (stat.isSymbolicLink() || (isDirectory ? !stat.isDirectory() : !stat.isFile())
      || (!isDirectory && stat.nlink !== 1)) throw new Error("Invalid trait catalog file identity");
  }
  if (!samePath(fs.realpathSync(target), target)) throw new Error("Invalid trait catalog resolved path");
  return target;
}
export function readCatalogFile(root: string, relative: string): Buffer {
  const target = regularPath(root, relative);
  // bigint stats: identity must not go through a lossy Number ino (src/fileIdentity.ts); nlink/size/times are bigint here too.
  const expected = fs.lstatSync(target, BIGINT);
  regularPath(root, relative);
  const fd = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const before = fs.fstatSync(fd, BIGINT);
    if (!before.isFile() || before.nlink !== 1n || before.size > 262144n || !sameFileId(before, expected) || before.ctimeMs !== expected.ctimeMs) throw new Error("Invalid trait catalog file size");
    const bytes = fs.readFileSync(fd), after = fs.fstatSync(fd, BIGINT), live = fs.lstatSync(target, BIGINT);
    if (BigInt(bytes.length) !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs
      || after.ctimeMs !== before.ctimeMs || !live.isFile() || live.isSymbolicLink()
      || !sameFileId(live, before)) throw new Error("Invalid trait catalog changed while reading");
    regularPath(root, relative);
    if (Buffer.from(bytes.toString("utf8")).compare(bytes) !== 0) throw new Error("Invalid trait catalog UTF-8");
    return bytes;
  } finally { fs.closeSync(fd); }
}
const read = readCatalogFile;
function strictYaml(source: string): unknown {
  const document = YAML.parseDocument(source, { strict: true, uniqueKeys: true, version: "1.2" });
  if (document.errors.length || document.warnings.length) throw new Error("Invalid trait YAML");
  const visit = (node: any): void => {
    if (!node || typeof node !== "object") return;
    if (YAML.isAlias(node) || node.anchor || node.tag) throw new Error("Invalid trait YAML alias or tag");
    if (Array.isArray(node.items)) for (const item of node.items) visit(item);
    if (Object.hasOwn(node, "key")) visit(node.key);
    if (Object.hasOwn(node, "value") && typeof node.value === "object") visit(node.value);
  };
  visit(document.contents);
  return document.toJS({ maxAliasCount: 0 });
}
export function loadCatalog(root: string): TraitCatalog {
  // Calling regularPath with a known required file also establishes root safety.
  const policyBytes = read(root, "policy.json"), bindingsBytes = read(root, "bindings.json");
  const policySource = policyBytes.toString("utf8"), bindingsSource = bindingsBytes.toString("utf8");
  strictYaml(policySource); strictYaml(bindingsSource); // JSON syntax plus duplicate-key rejection.
  const policy = parsePolicy(JSON.parse(policySource)), bindings = parseBindings(JSON.parse(bindingsSource));
  const manifest: Array<{ path: string; sha256: string }> = [];
  const traits = new Map<string, CatalogTrait>();
  const rootEntries = fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => compareStrings(a.name, b.name));
  if (rootEntries.length > 40) throw new Error("Invalid trait catalog entry limit");
  for (const entry of rootEntries) {
    if (entry.isSymbolicLink()) throw new Error("Invalid trait catalog symlink");
    if (entry.isFile()) {
      if (!ROOT_FILES.has(entry.name)) throw new Error("Invalid trait catalog root entry");
      const bytes = read(root, entry.name);
      manifest.push({ path: entry.name, sha256: hash(bytes) });
      continue;
    }
    if (!entry.isDirectory()) throw new Error("Invalid trait catalog entry type");
    const style = identifier(entry.name);
    regularPath(root, style, true);
    const entries = fs.readdirSync(path.join(root, style), { withFileTypes: true }).sort((a, b) => compareStrings(a.name, b.name));
if (entries.length > 257) throw new Error("Invalid trait work style entry limit");
    for (const child of entries) {
      const relative = style + "/" + child.name;
      if (child.isFile() && child.name === "README.md") { manifest.push({ path: relative, sha256: hash(read(root, relative)) }); continue; }
      if (!child.isDirectory() || child.isSymbolicLink()) throw new Error("Invalid trait work style entry");
      const id = identifier(child.name);
      regularPath(root, relative, true);
      const files = fs.readdirSync(path.join(root, style, id));
      if (files.length !== 1 || files[0] !== "TRAIT.md") throw new Error("Invalid trait directory contents");
      const file = relative + "/TRAIT.md", bytes = read(root, file);
      const source = bytes.toString("utf8");
      const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source);
      if (!match) throw new Error("Invalid trait frontmatter");
      const definition = parseDefinition(strictYaml(match[1]));
      if (definition.id !== id || definition.work_style !== style || traits.has(id)) throw new Error("Invalid duplicate or mismatched trait identity");
      const sha256 = hash(bytes);
      traits.set(id, { definition, sha256, path: file }); manifest.push({ path: file, sha256 });
      if (traits.size > 1000) throw new Error("Invalid trait catalog size limit");
    }
  }
  if (!traits.size) throw new Error("Invalid empty trait catalog");
  for (const trait of traits.values()) for (const id of trait.definition.conflicts_with) if (!traits.has(id)) throw new Error("Invalid unknown conflicting trait");
  for (const group of [bindings.work_styles, bindings.skills, bindings.personas])
    for (const ids of Object.values(group)) for (const id of ids) if (!traits.has(id)) throw new Error("Invalid unknown trait binding");
  for (const recipe of Object.values(bindings.hooks)) for (const id of recipe.traits) if (!traits.has(id)) throw new Error("Invalid unknown trait hook binding");
  let totalBytes = 0;
  for (const entry of manifest) {
    const bytes = read(root, entry.path); totalBytes += bytes.length;
    if (hash(bytes) !== entry.sha256 || totalBytes > 16 * 1024 * 1024) throw new Error("Invalid trait catalog changed or exceeds byte limit");
  }
  if (!read(root, "policy.json").equals(policyBytes) || !read(root, "bindings.json").equals(bindingsBytes)) throw new Error("Invalid trait catalog policy changed while reading");
  // Metadata is part of the source identity even when used only for introspection.
  return { traits, policy, bindings, sha256: hash(canonical(manifest.sort((a, b) => compareStrings(a.path, b.path)))) };
}
export function exclusion(definition: TraitDefinition, scope: TraitScope): string | undefined {
  if (scope.work_style && scope.work_style !== definition.work_style) return "work-style-mismatch";
  const applicable = definition.applicability;
  for (const [key, allowed] of [["phase", applicable.phases], ["artifact_type", applicable.artifact_types], ["language", applicable.languages]] as const) {
    if (!allowed || allowed.includes("*")) continue;
    if (!scope[key]) return "scope-" + key + "-required";
    if (!allowed.includes(scope[key]!)) return "scope-" + key + "-mismatch";
  }
  if (!scope.artifact_type && applicable.excluded_artifact_types?.length) return "scope-artifact_type-required-for-exclusions";
  if (scope.artifact_type && (applicable.excluded_artifact_types?.includes(scope.artifact_type) || applicable.excluded_artifact_types?.includes("*"))) return "artifact-type-excluded";
  return undefined;
}
export function coreText(traits: CatalogTrait[]): string {
  return traits.map(({ definition: d }) => canonical({ id: d.id, version: d.version, name: d.name, work_style: d.work_style,
    subject: d.subject, requirement: d.requirement, purpose: d.purpose, applicability: d.applicability, authority: d.authority, status: d.status })).join("\n");
}
export const CONTEXT_HEADER = "Selected advisory traits. Preserve native role authority, complete persona/panel reasoning, existing acceptance gates and permissions. Conditions and exceptions remain mandatory.\n";
export function contextText(traits: CatalogTrait[]): string {
  return traits.length ? CONTEXT_HEADER + coreText(traits) : "";
}
