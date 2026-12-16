# Orchestration traits

Owned work items, concrete dependencies and integration contracts.

These ten pilot definitions are opt-in advisory preferences. Selection is not verified compliance or approval. Complete requirements, conditions and exceptions are in each frontmatter; bodies are context and examples only. Existing permissions, native roles, model routing, review gates and full panel depth always apply.

## Scope vocabulary

- Phases: `planning`, `orchestration`.
- Artifact types: `work-item`, `dispatch-plan`, `workflow`.
- Match scope strings exactly. The runtime supports `*` as a wildcard; this category uses explicit values. Prose conditions and exceptions still require case-specific reasoning.

## Catalog

| Trait | Subject |
|---|---|
| [Concern-specific review](./orchestration-concern-specific-review/TRAIT.md) | Review task decomposition |
| [Critical path](./orchestration-critical-path/TRAIT.md) | Coordination priorities |
| [Dependency edge](./orchestration-dependency-edge/TRAIT.md) | Task graph correctness |
| [File ownership](./orchestration-file-ownership/TRAIT.md) | Parallel edit boundaries |
| [Interface handoff](./orchestration-interface-handoff/TRAIT.md) | Integration contract |
| [Progress signal](./orchestration-progress-signal/TRAIT.md) | Worker status |
| [Rebalancing cause](./orchestration-rebalancing-cause/TRAIT.md) | Workload adjustment |
| [Resolution backlog](./orchestration-resolution-backlog/TRAIT.md) | Review follow-through |
| [Scope exclusions](./orchestration-scope-exclusions/TRAIT.md) | Delegated scope |
| [Task acceptance](./orchestration-task-acceptance/TRAIT.md) | Dispatch clarity |

## Curated opt-in set

- [`orchestration-file-ownership`](./orchestration-file-ownership/TRAIT.md)
- [`orchestration-interface-handoff`](./orchestration-interface-handoff/TRAIT.md)

The curated list is a candidate set in [bindings.json](../bindings.json), subject to scope, conflict and byte limits. It does not activate this style or every trait. See the [root guide](../README.md), [provenance](../PROVENANCE.md) and [measurement notes](../METRICS.md).
