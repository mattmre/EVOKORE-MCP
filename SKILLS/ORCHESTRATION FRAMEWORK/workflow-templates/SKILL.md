---
name: workflow-templates
description: "Use when adapting retained workflow designs into explicit tasks supported by the current native harness and repository acceptance policy."
category: Orchestration Framework
metadata:
  version: "1.1.0"
  source: "evokore-orchestration"
  tags: ["workflows", "templates", "instructions", "orchestration"]
model: sonnet
routing-task: coding
---

# Workflow Design Templates

These retained JSON files describe proposed steps and dependencies. They are
design artifacts, not an executable workflow DAG service in EVOKORE. Their
`action`, `depends_on`, `condition`, retry, trigger, scheduling and interpolation
fields do not establish runtime support. Expressions are not automatically
evaluated and failure does not guarantee a final deliver step.

## Actual mechanisms

[SkillManager](../../../src/SkillManager.ts) implements `resolve_workflow` as
instruction selection. `execute_skill` lists or executes supported code fences
and exposes composition edges through `nextSteps`/`phase_skill`. It does not
load and schedule workflow JSON.
your project orchestration runner consumes
`AgentSpec[]` executable process specifications for OrchestrationRuntime, not
these templates.

Native `factory_workitem` is separate durable owner-scoped state: configured
workspaces, source versions, revisions, attempts and evidence. See
`configs/factory-workitems.example.json`.
A template, process launch, record or reviewer label grants no authority and
does not certify actual behavior.

## Retained designs

The JSON files here include incident triage, release readiness, code review,
research and content workflows. Inspect the actual file before adapting it;
a table or filename is not proof that a runnable service exists.
`master-555.json` retains the historical design. The maintained bounded checklist
and instruction plan live in
[master-workflow-555](<../../EVOKORE EXTENSIONS/master-workflow-555/SKILL.md>).
Panel instructions live in
[panel-of-experts](../panel-of-experts/SKILL.md); their JSON is under that skill's
`workflows/` directory, not an implicit runner registry.

## Adapt into native tasks

Select only the steps needed for the authorized objective and preserve the
user's requested depth. Give each task a compact packet: objective, task_epoch,
owner, source_identity, owned_paths, tool_names, permissions, acceptance and
results. Include one integration owner, current holds and explicit permitted
operations. Use real registered tool names. Roles do not override runtime
permissions. Read-only researchers return structured inline findings; the parent
persists them. Bind delayed replies to the original objective, epoch and source.

Use native delegation when available and permitted. Otherwise the parent can do
the bounded work directly. Optional claims supplement an ownership ledger; missing
claim tools do not require a permission bypass. Parallel work requires independent
paths, state and resources; keep verification source frozen. Do not infer merge
safety or independent review from a template's structure.

`scripts/panel-review-plan.js` prepares instructions and assembles receipts; it
does not execute LLMs, authenticate reviewers or persist reports. The parent must
arrange real review, validate source-bound results and persist them through an
authorized writer. Review selection follows task risk and user-requested depth,
without an automatic five-panel sequence. Numeric scores are not acceptance.

## Platforms and acceptance

Shell work goes through the registered shell tool, naming the target OS, shell,
working directory and actual executable. Windows PowerShell uses paths such as
`/path/to/repo`; Linux Bash uses paths such as `/work/EVOKORE-MCP`.
Use target-native interpreters and dependencies. Native checks that were not run
remain PENDING; a template does not certify Windows, Linux or ARM behavior.

Preserve the repository's acceptance policy. EVOKORE
the project verification policy requires actual
source inspection, behavioral regressions, the local build/test/smoke gate and
a fresh independent reviewer PASS at the exact source commit. A source-only plan
does not satisfy those checks or waive required failures.

Return actual results and the next action, including partial results when possible.
No fixed loop, check, panel or PR quota determines completion. Branch creation,
commits, PRs, merge, push and publication follow existing user authorization.
