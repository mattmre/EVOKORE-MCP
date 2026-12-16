# Debugging traits

Reproduction, controlled experiments and causal diagnosis.

These ten pilot definitions are opt-in advisory preferences. Selection is not verified compliance or approval. Complete requirements, conditions and exceptions are in each frontmatter; bodies are context and examples only. Existing permissions, native roles, model routing, review gates and full panel depth always apply.

## Scope vocabulary

- Phases: `debugging`.
- Artifact types: `diagnostic-report`, `source-code`, `runtime-trace`.
- Match scope strings exactly. The runtime supports `*` as a wildcard; this category uses explicit values. Prose conditions and exceptions still require case-specific reasoning.

## Catalog

| Trait | Subject |
|---|---|
| [Causal timeline](./debugging-causal-timeline/TRAIT.md) | Cross-component diagnosis |
| [Environment differential](./debugging-environment-differential/TRAIT.md) | Working versus failing comparison |
| [Failure record](./debugging-failure-record/TRAIT.md) | Error evidence capture |
| [Hypothesis prediction](./debugging-hypothesis-prediction/TRAIT.md) | Diagnostic hypothesis |
| [Minimal reproducer](./debugging-minimal-reproducer/TRAIT.md) | Diagnostic reduction |
| [Narrow experiment](./debugging-narrow-experiment/TRAIT.md) | Variable isolation |
| [Regression interval](./debugging-regression-interval/TRAIT.md) | Change localization |
| [Reproduction conditions](./debugging-reproduction-conditions/TRAIT.md) | Failure reproducibility |
| [Retained memory](./debugging-retained-memory/TRAIT.md) | Memory growth diagnosis |
| [Schedule race](./debugging-schedule-race/TRAIT.md) | Intermittent failure investigation |

## Curated opt-in set

- [`debugging-reproduction-conditions`](./debugging-reproduction-conditions/TRAIT.md)
- [`debugging-hypothesis-prediction`](./debugging-hypothesis-prediction/TRAIT.md)

The curated list is a candidate set in [bindings.json](../bindings.json), subject to scope, conflict and byte limits. It does not activate this style or every trait. See the [root guide](../README.md), [provenance](../PROVENANCE.md) and [measurement notes](../METRICS.md).
