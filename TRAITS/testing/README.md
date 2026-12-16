# Testing traits

Behavioral oracles, relevant scenarios and reliable test execution design.

These ten pilot definitions are opt-in advisory preferences. Selection is not verified compliance or approval. Complete requirements, conditions and exceptions are in each frontmatter; bodies are context and examples only. Existing permissions, native roles, model routing, review gates and full panel depth always apply.

## Scope vocabulary

- Phases: `testing`.
- Artifact types: `test-code`, `test-plan`.
- Match scope strings exactly. The runtime supports `*` as a wildcard; this category uses explicit values. Prose conditions and exceptions still require case-specific reasoning.

## Catalog

| Trait | Subject |
|---|---|
| [Boundary partitions](./testing-boundary-partitions/TRAIT.md) | Scenario selection |
| [Critical journey](./testing-critical-journey/TRAIT.md) | End-to-end scope |
| [Diagnostic test name](./testing-diagnostic-test-name/TRAIT.md) | Failure readability |
| [Fixture isolation](./testing-fixture-isolation/TRAIT.md) | Test data ownership |
| [Mock contract fidelity](./testing-mock-contract-fidelity/TRAIT.md) | Dependency substitution |
| [Mutation sensitivity](./testing-mutation-sensitivity/TRAIT.md) | Assertion strength |
| [Negative network path](./testing-negative-network-path/TRAIT.md) | Transport failure coverage |
| [Observable oracle](./testing-observable-oracle/TRAIT.md) | Test assertions |
| [Readiness condition](./testing-readiness-condition/TRAIT.md) | Asynchronous test synchronization |
| [Recovery outcome](./testing-recovery-outcome/TRAIT.md) | Failure recovery tests |

## Curated opt-in set

- [`testing-observable-oracle`](./testing-observable-oracle/TRAIT.md)
- [`testing-mock-contract-fidelity`](./testing-mock-contract-fidelity/TRAIT.md)

The curated list is a candidate set in [bindings.json](../bindings.json), subject to scope, conflict and byte limits. It does not activate this style or every trait. See the [root guide](../README.md), [provenance](../PROVENANCE.md) and [measurement notes](../METRICS.md).
