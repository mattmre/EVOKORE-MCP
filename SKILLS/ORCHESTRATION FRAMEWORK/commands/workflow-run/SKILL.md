---
name: workflow-run
description: "Use when translating a workflow design into explicit native-harness tasks while preserving actual tool capabilities, ownership and acceptance."
aliases: [workflow, run-workflow, dag-run]
category: orchestration
tags: [workflow, orchestration, instructions, templates]
archetype: AGT-013
version: 1.1.0
model: sonnet
routing-task: coding
---

# Workflow Run

Treat workflow JSON as a design to inspect and translate into authorized tasks.
There is no generic workflow DAG executor behind this command label. Loading
instructions does not schedule dependencies, evaluate template expressions,
spawn reviewers, run shell actions, retry failed steps or guarantee a deliver step.

## Choose the actual mechanism

| Mechanism | Implemented behavior |
|---|---|
| `resolve_workflow` | Searches skills and returns instructions for the caller to follow. |
| `execute_skill` | Lists/executes supported code fences, exposes composition `nextSteps` and can load a permitted `phase_skill` edge. It does not execute a workflow JSON dependency graph. |
| your project orchestration runner (if configured) | Reads `AgentSpec[]` process definitions for OrchestrationRuntime, not workflow JSON. |
| Native `factory_workitem` | Maintains durable owner-scoped work records and evidence using registered workspaces, revisions and source versions. |
| `scripts/panel-review-plan.js` | Prepares panel instructions and assembles supplied result receipts; it does not execute LLMs, authenticate reviewers or persist reports. |

See [SkillManager](../../../../src/SkillManager.ts),
your project orchestration runner and
`configs/factory-workitems.example.json` for the actual paths.
Factory records, composition edges and native harness task state are distinct.
None grants another mechanism's permissions or proves completion.

## Translate the design

Read only the template and relevant producer/caller paths. For each necessary
task, record objective, task_epoch, owner, source_identity, owned_paths,
tool_names, permissions, acceptance and results; include the integration owner
and current holds. Use the available native tools and explicit permitted
operations. Roles do not override runtime permissions.

Read-only researchers return structured inline findings; the parent persists
them. Accept delayed findings only for their originating objective, epoch and
source. Parallelize disjoint paths and independent resources; keep overlapping
edits and resource-heavy checks appropriately serialized. Preserve source freezes
and required independent review.

Treat `depends_on`, `condition`, `retry`, `timeout_seconds`, `triggers` and
interpolation strings in legacy templates as design notation. The parent must
arrange any real operation with an available authorized tool and observe its
outcome. Do not synthesize successful outputs for skipped or failed work.

## Panel helper example

For a panel actually selected by the user or task risk, prepare a JSON input file
with `panel_type`, `artifact` and exact `source_identity`. Preserve the requested
`challenge_depth`; the helper supports 1, 3 or 5. Report unsupported depth rather
than silently reducing the user's request. The helper emits a plan; actual
review happens through available native tools. Its receipt assembler checks
shape/source binding, not reviewer authenticity or truth.

Windows PowerShell, from the assigned checkout:

```powershell
Set-Location -LiteralPath '/path/to/repo'
node scripts/panel-review-plan.js --plan '/path/to/repo'
```

Linux Bash equivalent:

```bash
cd '/work/EVOKORE-MCP'
node scripts/panel-review-plan.js --plan '/work/evidence/panel-input.json'
```

## Acceptance and handoff

Return actual outputs, source identity, effects, failures and remaining work.
A failed step has no guaranteed final callback; the parent reports partial
results when available and preserves recoverable job IDs.

Follow the repository's policy; EVOKORE uses
the project verification policy, including the
local build/test/smoke gate and a fresh independent reviewer PASS at the exact
source commit. Preserve requested depth. No fixed panel, loop, check or PR quota
replaces evidence, and no branch, merge or push happens automatically.
