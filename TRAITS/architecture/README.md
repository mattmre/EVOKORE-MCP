# Architecture traits

Dependencies, domain boundaries and recorded design tradeoffs.

These ten pilot definitions are opt-in advisory preferences. Selection is not verified compliance or approval. Complete requirements, conditions and exceptions are in each frontmatter; bodies are context and examples only. Existing permissions, native roles, model routing, review gates and full panel depth always apply.

## Scope vocabulary

- Phases: `planning`, `design`.
- Artifact types: `design-document`, `source-code`, `api-contract`.
- Match scope strings exactly. The runtime supports `*` as a wildcard; this category uses explicit values. Prose conditions and exceptions still require case-specific reasoning.

## Catalog

| Trait | Subject |
|---|---|
| [Alternative consequences](./architecture-alternative-consequences/TRAIT.md) | Design tradeoffs |
| [Bounded vocabulary](./architecture-bounded-vocabulary/TRAIT.md) | Domain terminology |
| [Consistency boundary](./architecture-consistency-boundary/TRAIT.md) | State consistency |
| [Decision drivers](./architecture-decision-drivers/TRAIT.md) | Design criteria |
| [Decision reversibility](./architecture-decision-reversibility/TRAIT.md) | Design evolution |
| [Dependency direction](./architecture-dependency-direction/TRAIT.md) | Architectural dependencies |
| [Failure containment](./architecture-failure-containment/TRAIT.md) | Dependency failure design |
| [Replacement seam](./architecture-replacement-seam/TRAIT.md) | Component replacement |
| [Runtime boundary](./architecture-runtime-boundary/TRAIT.md) | Environment-dependent design |
| [Version transition](./architecture-version-transition/TRAIT.md) | API evolution design |

## Curated opt-in set

- [`architecture-decision-drivers`](./architecture-decision-drivers/TRAIT.md)
- [`architecture-replacement-seam`](./architecture-replacement-seam/TRAIT.md)

The curated list is a candidate set in [bindings.json](../bindings.json), subject to scope, conflict and byte limits. It does not activate this style or every trait. See the [root guide](../README.md), [provenance](../PROVENANCE.md) and [measurement notes](../METRICS.md).
