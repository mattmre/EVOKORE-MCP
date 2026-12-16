# Review traits

Evidence-grounded findings about a changed candidate.

These ten pilot definitions are opt-in advisory preferences. Selection is not verified compliance or approval. Complete requirements, conditions and exceptions are in each frontmatter; bodies are context and examples only. Existing permissions, native roles, model routing, review gates and full panel depth always apply.

## Scope vocabulary

- Phases: `review`.
- Artifact types: `source-code`, `configuration`, `change-set`.
- Match scope strings exactly. The runtime supports `*` as a wildcard; this category uses explicit values. Prose conditions and exceptions still require case-specific reasoning.

## Catalog

| Trait | Subject |
|---|---|
| [Actionable location](./review-actionable-location/TRAIT.md) | Finding repair scope |
| [Boundary input](./review-boundary-input/TRAIT.md) | Input review |
| [Changed path coverage](./review-changed-path-coverage/TRAIT.md) | Review breadth |
| [Compatibility consumer](./review-compatibility-consumer/TRAIT.md) | Consumer contract review |
| [Failure effect trace](./review-failure-effect-trace/TRAIT.md) | Failure-path review |
| [Impact chain](./review-impact-chain/TRAIT.md) | Finding causality |
| [Interleaving witness](./review-interleaving-witness/TRAIT.md) | Concurrency review |
| [Preference separation](./review-preference-separation/TRAIT.md) | Review signal |
| [Severity rationale](./review-severity-rationale/TRAIT.md) | Finding priority |
| [Uncertainty label](./review-uncertainty-label/TRAIT.md) | Review epistemics |

## Curated opt-in set

- [`review-impact-chain`](./review-impact-chain/TRAIT.md)
- [`review-uncertainty-label`](./review-uncertainty-label/TRAIT.md)

The curated list is a candidate set in [bindings.json](../bindings.json), subject to scope, conflict and byte limits. It does not activate this style or every trait. See the [root guide](../README.md), [provenance](../PROVENANCE.md) and [measurement notes](../METRICS.md).
