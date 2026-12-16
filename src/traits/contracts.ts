/** Native advisory preferences. None of these records grants authority or selects a model. */
export type TraitOriginKind = "skill" | "persona" | "hook" | "request" | "workflow";
export interface TraitReference { path: string; sha256: string; revision: string; section: string; }
export interface TraitDefinition {
  id: string; version: number; name: string; work_style: string;
  subject: string; requirement: string; purpose: string;
  applicability: { phases: string[]; artifact_types: string[]; languages?: string[]; excluded_artifact_types?: string[]; conditions?: string; exceptions?: string[] };
  status: "pilot"; authority: "advisory"; conflicts_with: string[];
  provenance: { kind: "skill-derived" | "persona-derived" | "native-authored"; references: TraitReference[] };
}
export interface TraitScope {
  work_style?: string; phase?: string; artifact_type?: string; language?: string;
  skill?: string; persona?: string; hook?: string; workspace_id?: string; work_id?: string; source_version?: string;
}
export interface TraitBindings {
  version: 1;
  work_styles: Record<string, string[]>;
  skills: Record<string, string[]>;
  personas: Record<string, string[]>;
  hooks: Record<string, { enabled: false; traits: string[] }>;
}
export interface TraitPolicy {
  version: 1;
  selection: { enabled_by_default: false; max_traits: number; max_context_bytes: number };
  inspection: { automatic: false; max_rounds: number; max_delegates: number; evaluation_role: "review" | "verify" };
  protected: { panel_depth: true; native_roles: true; permissions: true; gate_l: true };
}
export interface TraitCallerContext { transport: "http" | "stdio"; owner?: string | null; role?: string | null; session_id?: string | null; }
export interface TraitSelectionRecord {
  version: 1; id: string; owner: string; scope: TraitScope; origin_kind: TraitOriginKind; origin_ref: string;
  profile_ids?: string[];
  selected: Array<{ id: string; sha256: string; reason: string; provenance: TraitDefinition["provenance"] }>;
  excluded: Array<{ id: string; reason: string }>;
  trait_set_sha256: string; catalog_sha256: string; context_text: string; context_sha256: string;
  context_bytes: number; estimated_tokens: number; estimate_method: "utf16-code-units/4-not-provider-usage";
  recorded_at: string;
}
