# Handoff traits

Source-specific state, evidence and first continuation actions.

These ten pilot definitions are opt-in advisory preferences. Selection is not verified compliance or approval. Complete requirements, conditions and exceptions are in each frontmatter; bodies are context and examples only. Existing permissions, native roles, model routing, review gates and full panel depth always apply.

## Scope vocabulary

- Phases: `handoff`.
- Artifact types: `handoff`, `checkpoint`, `session-report`.
- Match scope strings exactly. The runtime supports `*` as a wildcard; this category uses explicit values. Prose conditions and exceptions still require case-specific reasoning.

## Catalog

| Trait | Subject |
|---|---|
| [Artifact custody](./handoff-artifact-custody/TRAIT.md) | Output locations |
| [Completed versus pending](./handoff-completed-versus-pending/TRAIT.md) | Progress accounting |
| [Decision rationale](./handoff-decision-rationale/TRAIT.md) | Handoff decisions |
| [First resume action](./handoff-first-resume-action/TRAIT.md) | Continuation instructions |
| [Owner transfer](./handoff-owner-transfer/TRAIT.md) | Continuation ownership |
| [Review state](./handoff-review-state/TRAIT.md) | Handoff review continuity |
| [Runtime assumptions](./handoff-runtime-assumptions/TRAIT.md) | Resume environment |
| [Source anchor](./handoff-source-anchor/TRAIT.md) | Resume identity |
| [Unresolved blocker](./handoff-unresolved-blocker/TRAIT.md) | Handoff blockers |
| [Verification boundary](./handoff-verification-boundary/TRAIT.md) | Handoff validation claims |

## Curated opt-in set

- [`handoff-source-anchor`](./handoff-source-anchor/TRAIT.md)
- [`handoff-first-resume-action`](./handoff-first-resume-action/TRAIT.md)

The curated list is a candidate set in [bindings.json](../bindings.json), subject to scope, conflict and byte limits. It does not activate this style or every trait. See the [root guide](../README.md), [provenance](../PROVENANCE.md) and [measurement notes](../METRICS.md).
