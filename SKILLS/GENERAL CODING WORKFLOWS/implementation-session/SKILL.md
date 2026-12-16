---
name: implementation-session
description: "Use for a scoped implementation batch: establish current source and ownership, apply the repair, verify actual behavior and leave a precise handoff."
model: sonnet
routing-task: coding
---

# Implementation Session

Carry the user's authorized objective through implementation and verification.
Start with current repository guidance, the relevant handoff and actual Git state.
Read the affected producer/caller paths and prior decisions before choosing a
repair. Do not turn a bounded task into an exhaustive local/remote branch audit.

## Establish ownership and a task packet

Record objective, task_epoch, owner, source_identity, owned_paths, tool_names,
permissions, acceptance and results. Assign one integration owner. Include current
holds, the expected result format and source/evidence references. A compact packet
should let the worker act without copying the parent's full conversation.

Use actual registered tools. Roles do not override runtime permissions, filesystem
restrictions, RBAC or HITL. In director mode, give implementers the write authority
the assignment requires within those limits. Read-only researchers return
structured inline findings; the parent persists them in the existing authorized
ledger. Apply delayed replies only to the originating objective, epoch and source.

Check current ownership before editing; preserve unrelated dirty files. Use
available permitted claims or the integration owner's ledger, and isolate
overlapping edits when needed. Missing optional claim tools are not a mandate to
bypass permissions. Inspect only branch/worktree state relevant to the task unless
the user requested a broader audit; preserve requested audit depth when they did.

## Implement one coherent batch

Define observable success and the minimal repair. Reuse existing patterns,
dependencies and caches. Delegate genuinely independent paths/resources in parallel;
serialize conflicting edits and heavy checks that share constrained resources.
Keep the source frozen while it is under test.

`resolve_workflow` returns skill instructions. `execute_skill` handles code blocks
and composition edges; neither launches a workflow DAG. The orchestration runner
takes `AgentSpec[]`, while native `factory_workitem` stores durable owner-scoped
work state. Use those mechanisms only when the assigned task needs them and their
permissions/setup are present. A returned plan or state record is not acceptance.

## Review and verify

Inspect the complete diff and trace the changed behavior before spending a build.
Select additional reviews from concrete risk and the user's requested depth.
`scripts/panel-review-plan.js` prepares instructions and assembles receipts; it
does not execute LLMs, authenticate reviewers or persist reports. Arrange actual
native review and parent persistence when needed. There is no automatic five-panel
review, fixed inspection loop, check count or PR quota.

Respect user holds on builds/tests. After the full batch freeze, run relevant
checks and regressions, then the canonical gate at the candidate required by
repository policy. Retain failures and source identity; rerun affected checks only
when a change or unresolved concern invalidates evidence. Preserve mandatory
independent adversarial review. User-requested depth is not reduced for convenience.

In EVOKORE, the project verification policy requires
the local build/test/smoke gate and a fresh independent reviewer PASS at the exact
source commit. Numeric scoring and historical block flags do not replace it.
A source review or focused PASS is not whole-release acceptance.

Use the registered shell tool and label target OS/shell. From the assigned
workspace, these commands inspect state without creating branches:

Windows PowerShell:

```powershell
git -C '/path/to/repo' status --short
```

Linux Bash:

```bash
git -C '/work/EVOKORE-MCP' status --short
```

## Handoff

Return changed paths, source identity, actual checks/effects, remaining work and
the precise next action. Persist through the authorized parent/writer and release
owned edit claims. Preserve recoverable job IDs when work remains active. Do not
invent logs or duplicate ledgers to fill idle time. Branch creation, commits, PRs,
merges and pushes occur only within the user's existing authorization.
