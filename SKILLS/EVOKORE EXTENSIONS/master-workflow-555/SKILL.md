---
name: master-workflow-555
description: "Use when a coding task needs an explicit plan, source exploration, implementation, verification and handoff, scaled to its scope and repository acceptance policy."
aliases: [master-555, 5-5-5, master-workflow]
category: EVOKORE Extensions
tags: [orchestration, workflow, master, phases, evidence]
metadata:
  version: "1.1.0"
  source: "EVOKORE"
model: opus
routing-task: architecture
---

# Master Workflow 5/5/5

Use Plan, Explore, Implement, Verify and Handoff as a task checklist. The historical
5/5/5 name is retained for discovery; it imposes no panel count or extra approval.
Choose work and review depth from the user's request, actual risk and repository
acceptance requirements. Preserve explicitly requested depth.

## Mechanism and authority

[SkillManager](../../../src/SkillManager.ts) implements the catalog tools.
`resolve_workflow` selects and returns skill instructions. `execute_skill` lists
or executes indexed code blocks and exposes composition edges through
`nextSteps`/`phase_skill`; it does not schedule this checklist as a workflow DAG.
A phase selection does not run a dependency graph.

your project orchestration runner reads an array
of `AgentSpec` process definitions for OrchestrationRuntime. It does not read this
skill's workflow JSON. Native `factory_workitem` is a separate durable,
owner-scoped mechanism with registered workspaces, source versions, revisions
and evidence operations; see `configs/factory-workitems.example.json`.
A work-item record, process launch or returned instruction is not acceptance.

[workflows/master-workflow-555.json](workflows/master-workflow-555.json) is an
instruction plan, not an executable scheduler. The older
[master-555.json](<../../ORCHESTRATION FRAMEWORK/workflow-templates/master-555.json>)
is retained as a legacy design artifact; its conditions and execution fields
do not establish supported runtime behavior.

## Task handoff

Before delegation, give each worker a compact task packet: objective, task_epoch,
owner, source_identity, owned_paths, tool_names, permissions, acceptance and results.
Record the integration owner and the permitted operations, including current
holds. Use actual available tool names. Roles describe responsibilities and do
not override runtime permissions. Read-only researchers return structured inline
findings; the parent persists them in the existing authorized evidence location.
Accept delayed results only for their original objective, epoch and source.

## Phases and evidence

| Phase | Work | Evidence to retain |
|---|---|---|
| Plan | State the objective, boundaries, success criteria and current owner. | Concrete contracts and authorized paths. |
| Explore | Trace the affected producer, caller and dependencies. | Source references, findings and uncertainties. |
| Implement | Apply a coherent repair batch within owned paths. | Changed files and source identity; preserve unrelated work. |
| Verify | Review the batch, then run affected behavior checks after any freeze hold is released. | Actual commands, outputs, effects, failures and native-platform limits. |
| Handoff | Return results and the precise next action; persist through the authorized parent. | PASS/FAIL/PENDING per contract and remaining work. |

Delegate disjoint work in parallel when files, state and resources are independent.
Keep source frozen during checks; preserve required independent adversarial review.
Avoid repeating broad checks unless a change or unresolved failure invalidates
their evidence. Continue until acceptance is met or a concrete external blocker
requires an honest handoff. No fixed loop, check or PR quota determines completion.

## Reviews and acceptance

Select architecture, feasibility, code refinement, testing or documentation review
when the task warrants it; there is no automatic five-panel review.
The registered panel skill is
[panel-of-experts](<../../ORCHESTRATION FRAMEWORK/panel-of-experts/SKILL.md>).
`scripts/panel-review-plan.js` prepares instructions and assembles result receipts;
it does not execute LLMs, authenticate reviewers or persist reports. The parent
must arrange actual independent review through available native tools, verify
source-bound findings, and persist authorized results. Preserve requested depth;
report helper limitations rather than silently reducing it.

In this repository, the project verification policy
requires production-path regressions, the canonical local build/test/smoke gate
and a fresh independent reviewer PASS at the exact source commit. Required
failures remain failures. Numeric BHS scores and historical block flags do not
replace that policy; a scoped PASS does not certify the whole release.

This skill does not commit, open PRs, create branches, merge or push automatically.
Perform such actions only within the user's existing authorization and actual
repository policy. A failed phase has no guaranteed delivery callback: the parent
reports verified partial results when it can and preserves recoverable job IDs.
