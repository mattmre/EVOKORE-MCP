# Efficiency traits

Measured performance and context work with required coverage intact.

These ten pilot definitions are opt-in advisory preferences. Selection is not verified compliance or approval. Complete requirements, conditions and exceptions are in each frontmatter; bodies are context and examples only. Existing permissions, native roles, model routing, review gates and full panel depth always apply.

## Scope vocabulary

- Phases: `planning`, `implementation`, `optimization`.
- Artifact types: `source-code`, `workflow`, `performance-report`.
- Match scope strings exactly. The runtime supports `*` as a wildcard; this category uses explicit values. Prose conditions and exceptions still require case-specific reasoning.

## Catalog

| Trait | Subject |
|---|---|
| [Cache freshness](./efficiency-cache-freshness/TRAIT.md) | Repeated metadata computation |
| [Comparable baseline](./efficiency-comparable-baseline/TRAIT.md) | Performance comparison |
| [Context pressure](./efficiency-context-pressure/TRAIT.md) | Context planning |
| [Feedback path](./efficiency-feedback-path/TRAIT.md) | Test pipeline efficiency |
| [Independent batch](./efficiency-independent-batch/TRAIT.md) | Transport overhead |
| [Lazy parse boundary](./efficiency-lazy-parse-boundary/TRAIT.md) | Deferred deserialization |
| [Local resource meter](./efficiency-local-resource-meter/TRAIT.md) | Self-hosted resource reporting |
| [Lookup index](./efficiency-lookup-index/TRAIT.md) | Repeated keyed lookup |
| [Partial boot isolation](./efficiency-partial-boot-isolation/TRAIT.md) | Independent startup work |
| [Profile bottleneck](./efficiency-profile-bottleneck/TRAIT.md) | Optimization target |

## Curated opt-in set

- [`efficiency-profile-bottleneck`](./efficiency-profile-bottleneck/TRAIT.md)
- [`efficiency-comparable-baseline`](./efficiency-comparable-baseline/TRAIT.md)

The curated list is a candidate set in [bindings.json](../bindings.json), subject to scope, conflict and byte limits. It does not activate this style or every trait. See the [root guide](../README.md), [provenance](../PROVENANCE.md) and [measurement notes](../METRICS.md).
