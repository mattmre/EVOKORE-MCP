# Implementation traits

Boundary conversion, state operations and explicit outcomes while writing source.

These ten pilot definitions are opt-in advisory preferences. Selection is not verified compliance or approval. Complete requirements, conditions and exceptions are in each frontmatter; bodies are context and examples only. Existing permissions, native roles, model routing, review gates and full panel depth always apply.

## Scope vocabulary

- Phases: `implementation`.
- Artifact types: `source-code`, `configuration`.
- Match scope strings exactly. The runtime supports `*` as a wildcard; this category uses explicit values. Prose conditions and exceptions still require case-specific reasoning.

## Catalog

| Trait | Subject |
|---|---|
| [Boundary adapter](./implementation-boundary-adapter/TRAIT.md) | External data conversion |
| [Collection bound](./implementation-collection-bound/TRAIT.md) | Collection API shape |
| [Degraded result label](./implementation-degraded-result-label/TRAIT.md) | Fallback semantics |
| [Domain invariant](./implementation-domain-invariant/TRAIT.md) | Business validation |
| [Expected error result](./implementation-expected-error-result/TRAIT.md) | Expected failure representation |
| [Explicit domain names](./implementation-explicit-domain-names/TRAIT.md) | Naming clarity |
| [Independent validation errors](./implementation-independent-validation-errors/TRAIT.md) | Batch input feedback |
| [Operation semantics](./implementation-operation-semantics/TRAIT.md) | API operation intent |
| [Resource lifetime](./implementation-resource-lifetime/TRAIT.md) | Resource ownership |
| [Single state transition](./implementation-single-state-transition/TRAIT.md) | Mutation cohesion |

## Curated opt-in set

- [`implementation-boundary-adapter`](./implementation-boundary-adapter/TRAIT.md)
- [`implementation-expected-error-result`](./implementation-expected-error-result/TRAIT.md)

The curated list is a candidate set in [bindings.json](../bindings.json), subject to scope, conflict and byte limits. It does not activate this style or every trait. See the [root guide](../README.md), [provenance](../PROVENANCE.md) and [measurement notes](../METRICS.md).
