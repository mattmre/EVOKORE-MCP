# Native advisory traits pilot

This catalog contains 100 native-authored pilot traits in ten work styles. A trait is a small, explicitly selected preference for how to approach a scoped task. It is not a role, a model selector, a mandatory gate, a canned expert answer or an approval.

## Opt-in use

Use the existing EVOKORE native tool named `traits` to inspect status, list or get definitions, then explicitly select a small set for a task. Its operations are `status`, `list`, `get`, `select`, `inspection_plan`, `record_assessment` and `usage`. This catalog does not run a model, delegate, hook, build or check by itself.

A selection records caller-supplied `origin_kind`, `origin_ref` and optional `reasons` as attribution. The server validates the binding, scope, owner, current catalog/source identities and supplied work/source binding; those checks do not authenticate which persona or call stack authored the request. Bindings propose small candidate sets for an explicit source and do not activate globally. Choose phase and artifact type from the category vocabulary and bind work to a work ID and source version where supplied by the factory.

## Work styles

| Work style | Focus |
|---|---|
| [implementation](./implementation/README.md) | Boundary conversion, state operations and explicit outcomes. |
| [review](./review/README.md) | Evidence-grounded findings about a changed candidate. |
| [architecture](./architecture/README.md) | Dependencies, domain boundaries and recorded tradeoffs. |
| [testing](./testing/README.md) | Behavioral oracles, relevant scenarios and reliable execution design. |
| [debugging](./debugging/README.md) | Reproduction, controlled experiments and causal diagnosis. |
| [documentation](./documentation/README.md) | Accurate guides and consumer-facing references. |
| [handoff](./handoff/README.md) | Source-specific state and concrete continuation actions. |
| [orchestration](./orchestration/README.md) | Owned work, concrete dependencies and integration contracts. |
| [evidence](./evidence/README.md) | Reproducible observations with clear claim limits. |
| [efficiency](./efficiency/README.md) | Measured performance and context work with required coverage intact. |

## Metadata and complete scope

Each `TRAITS/<work-style>/<id>/TRAIT.md` has YAML frontmatter matching [schema.json](./schema.json) and the shared [TypeScript contract](../src/traits/contracts.ts). `subject`, `requirement`, `purpose` and `applicability` contain the complete advisory core. Applicability includes phases, artifact types, optional languages, excluded artifact types, prose conditions and exceptions. Markdown bodies add context and examples only.

Scope values are case-sensitive literal strings, with `*` reserved as the runtime wildcard. Exclusions take precedence over a matching artifact type. Conditions and exceptions are emitted for case-specific reasoning; structural selection does not prove those conditions hold or the requirement was followed. Language restrictions apply only when declared.

Every definition has `status: pilot`, `authority: advisory`, a version and provenance references. IDs are globally unique and prefixed by work style. The pilot declares no mutually exclusive pairs; `conflicts_with: []` does not prove compatibility in every task.

## Policy and bindings

[policy.json](./policy.json) disables selection by default and caps a selection at four traits and 4,096 emitted context bytes. Structural scope mismatches are recorded as exclusions in a successful selection. If the remaining selection violates a declared conflict, trait-count limit or context-byte limit, the entire transaction is rejected before any selection or usage record is persisted; the server does not truncate requirements or exclude traits to fit a limit.

Inspection is not automatic; a permitted inspection plan is capped at two rounds and one delegate, using the native review role by default. These are configurable pilot choices, not measured optima. A valid recorded assessment can carry a stop outcome, and further assessment rounds are rejected once inspection stops or reaches its round limit. Stopped unresolved work remains unresolved and does not produce approval.

[bindings.json](./bindings.json) has exact-name and repository-path aliases for existing skills and named persona headings. Persona path aliases use `<relative roster path>#<exact heading>` as documented lookup keys rather than URL anchors. The hook recipes `recipe:before-review-advisory` and `recipe:before-handoff-advisory` both have `enabled: false`, are not installed or scheduled, and cannot be activated through selection.

## Preserved authority

Selecting or assessing traits does not change native role selection, host/provider model authority, effort or fallback semantics, permission checks, human consent, required independent review, Gate L or panel depth. A persona retains its full expertise, original reasoning and runtime-generated questions. Traits provide no prewritten panel questions or findings and do not replace debate or convergence.

An advisory finding is not an official BHK review event or human approval. Failed, repeated or inconclusive findings stay unresolved. Read [BHK-INTEGRATION.md](./BHK-INTEGRATION.md) for that boundary.

## Introspection files

- [catalog.json](./catalog.json): complete index and metadata snapshot with hashes of each full trait file.
- [manifest.json](./manifest.json): file and source digests from authoring; excludes itself to avoid a self-hash cycle.
- [PROVENANCE.md](./PROVENANCE.md): derivation method, exact source pins and caveats.
- [METRICS.md](./METRICS.md): measured authored sizes and estimate/observation distinctions.

The trait files are authoritative catalog content. Indexes and manifests are reviewable snapshots and must be refreshed after catalog edits. They cannot establish runtime compliance, provider usage, quota savings or release acceptance.
