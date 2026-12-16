---
name: agentic-jujutsu
description: "Use when coordinating concurrent repository writers: assign disjoint ownership, isolate overlapping edits and reconcile changes against actual Git and runtime evidence."
aliases: [jujutsu, multi-agent-vcs, non-locking-vcs, agent-concurrency]
category: orchestration
tags: [multi-agent, vcs, git, conflict-resolution, claims, concurrency]
archetype: AGT-019
version: 1.1.0
model: sonnet
routing-task: coding
---

# Agentic Jujutsu

Coordinate writers with explicit ownership and isolated workspaces where needed.
This skill documents a collaboration procedure. The repository provides resource
claims and process lifecycle tools; it implements no AST-aware merge engine or
measured automatic conflict-resolution rate.

## Assign before writing

Give each writer a compact task packet: objective, task_epoch, owner,
source_identity, owned_paths, tool_names, permissions, acceptance and results.
Record one integration owner, current holds and the source baseline. Roles do
not override runtime permissions. Use the actual registered tools available to
the session. Read-only researchers return structured inline findings; the parent
persists them and applies delayed results only to the originating epoch and source.

Use disjoint owned paths in a shared unfrozen worktree. Isolate overlapping edits
or edits that would change files used by a running check. Preserve unrelated dirty
work and retained evidence. A branch or worktree name does not establish ownership
or acceptance; verify current Git state.

## Optional resource claims

When available and permitted, [ClaimsManager](../../../src/ClaimsManager.ts)
offers `claim_list`, `claim_acquire`, `claim_release` and `claim_sweep`.
Claims coordinate exact resource identifiers. They do not compare line ranges,
enforce filesystem access or merge edits. Agree on one normalized identifier for
each owned resource; aliases are not an overlap detector.

A claim uses the producer's `resource`, `agentId` and optional `ttlMs` fields:

```json
{
  "tool": "claim_acquire",
  "arguments": {
    "resource": "file:/path/to/repo",
    "agentId": "implementer-task-epoch-1",
    "ttlMs": 30000
  }
}
```

This example uses a Windows absolute path. On Linux use the corresponding
`fil/path/to/worktree` resource. Release the same resource
with the same `agentId` using `claim_release`; no `claimId` is required.
Release after the owned edit batch. `claim_sweep` takes no arguments and removes
expired/dead-process claims; use it only when that cleanup is authorized.

If claim tools are unavailable or denied, use the integration owner's path ledger
or an isolated worktree. Report that fallback and unresolved conflicts. Missing
optional claims do not require a permission bypass or halt disjoint authorized
work. A claim never grants write, process, HITL or publication permission.

## Isolate and reconcile

Use the registered shell tool for Git commands, with an explicit working directory.
Windows PowerShell example, after substituting the assigned workspace:

```powershell
git -C '/path/to/repo' status --short
```

Linux Bash equivalent:

```bash
git -C '/work/EVOKORE-MCP' status --short
```

Create isolated worktrees only when authorized or necessary within the assigned
scope; do not create branches as a ritual. [FleetManager](../../../src/FleetManager.ts)
`fleet_spawn` launches one executable with `command`, optional `args` and `resource`.
It does not accept a branch/count fan-out specification or create Git worktrees.
`fleet_release` terminates a process tree; it is not a worktree cleanup command.

The integration owner reconciles real diffs and uses ordinary Git operations
within authorization. Resolve overlapping edits by inspecting both intents and
the resulting call paths. Do not infer compatible changes from intent labels or
a successful textual merge. Run affected regressions on the integrated source
after the batch freeze; preserve required independent review and native-platform
evidence. Unresolved semantic conflicts remain explicit failures or open work.

Preserve user-requested depth and follow the repository's acceptance policy; EVOKORE uses
the project verification policy. A claim, isolated
test PASS or clean merge does not certify the integrated feature. No branch,
merge, push, release, claim sweep or deletion is automatic.
