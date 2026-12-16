---
name: agent-spawn
description: "Use when delegating a bounded task to an available native specialist with explicit ownership, source identity and runtime permissions."
aliases: [spawn, spawn-agent, sub-agent]
category: orchestration
tags: [agent, spawn, orchestration, delegation, parallel]
archetype: AGT-019
version: 1.1.0
model: sonnet
routing-task: coding
---

# Agent Spawn

This skill supplies delegation instructions. `/agent-spawn` is a skill/command
label, not an EVOKORE MCP spawning method. Inspect the current harness's actual
registered tool names and capability restrictions before delegating. Use a native
spawn/delegate tool when available and permitted; otherwise the parent can perform
the bounded work or hand off a packet. Do not invent an `Agent` tool or retry an
unavailable method unchanged.

## Compact task packet

Record objective, task_epoch, owner, source_identity, owned_paths, tool_names,
permissions, acceptance and results. Include the integration owner, holds and
the result format. Example only: replace source identity and tool names with
verified current values before delegation.

```json
{
  "objective": "Trace the skill catalog producer and caller without editing source.",
  "task_epoch": "catalog-trace-1",
  "owner": "researcher-1",
  "integration_owner": "parent",
  "source_identity": "<actual workspace, commit and dirty-diff identity>",
  "owned_paths": [],
  "tool_names": ["exec_command"],
  "permissions": {
    "operations": ["read relevant source through the registered shell tool"],
    "write": false,
    "external_actions": [],
    "holds": ["no builds or tests until the full batch freeze"]
  },
  "acceptance": ["Name the real producer/caller path and support findings with source references."],
  "results": {
    "delivery": "inline-to-parent",
    "fields": ["source_identity", "findings", "evidence", "uncertainties", "next_action"]
  }
}
```

Read-only researchers return structured inline findings; the parent persists them
in the existing authorized evidence record. Do not require a researcher to write
a report file to complete a read-only assignment. Apply delayed results only to
their originating objective, task epoch and source. Retain recoverable job IDs.

## Roles and execution

Researcher, implementer, tester, reviewer, architect and debugger describe duties.
Roles do not override runtime permissions, filesystem restrictions, RBAC or HITL.
Give implementers the write capability their assignment needs within the available
runtime limits. Name owned paths before writing; preserve unrelated changes.

Run tasks in parallel only when paths, state and resources are genuinely
independent. Use isolated workspaces for overlapping edits or edits that conflict
with frozen-source verification. Optional claim tools can supplement the parent's
ownership ledger when available and permitted; they are not a prerequisite for
disjoint authorized work. Process spawning and claims do not create worktrees.

Use the registered shell tool with an explicit target OS, shell and working
directory. A Windows PowerShell workspace such as `/path/to/repo` must not
be passed unchanged to a Linux Bash worker using `/work/EVOKORE-MCP`. Do not copy
Windows dependencies onto a Linux/ARM target.

## Result and acceptance

The parent checks source binding, reconciles findings, persists results through an
authorized writer, and reports the actual checks and remaining work. Harness
replay/analytics can record supported observed events; this skill does not
guarantee a captured spawn or invent subagent counts.

Preserve user-requested depth and repository acceptance. EVOKORE
the project verification policy requires a fresh
independent adversarial reviewer PASS at the exact source commit plus the local
build/test/smoke gate; the implementer cannot attest their own independent review.
There is no automatic panel sequence or PR quota. No branch, merge, push,
publication or additional write authority follows from delegation.
