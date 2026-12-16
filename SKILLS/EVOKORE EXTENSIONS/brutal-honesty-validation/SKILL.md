---
name: brutal-honesty-validation
description: "Use when a completion claim needs source inspection, production-path regressions and independent review under the repository's actual acceptance policy."
aliases: [brutal-honesty, bhv, honest-review, completion-check, anti-scaffold]
category: quality
tags: [validation, completion, evidence, defect-detection, integration]
version: 1.1.0
model: sonnet
routing-task: coding
---

# Brutal Honesty Validation

Validate concrete behavior and report PASS, FAIL or PENDING for each required
contract. Completion follows evidence and the repository's acceptance policy;
numeric scores, repeated inspection counts and optimistic prose are not acceptance.

## Define the claim

Record the objective, task_epoch, owner, source_identity, owned_paths, tool_names,
permissions, acceptance and results before delegating work. Preserve the user's
requested depth and scope. Roles do not override runtime permissions. Read-only
researchers return structured inline findings with source references; the parent
persists them in the existing authorized record. Delayed results apply only to
their original objective, epoch and source.

List the behavioral contracts, caller/producer boundaries, expected observable
effects, supported platforms and evidence freshness requirements. Distinguish a
scoped implementation claim from merge, release and live-adoption acceptance.

## Inspect and repair

Trace actual entry points through their dependencies. Look for missing wiring,
swallowed failures, fabricated metrics, stale sources, security boundary errors
and fixtures presented as live results. Treat an empty collection or guard as a
defect only when it violates the contract; syntax alone is not a finding.

Fix confirmed in-scope defects in one coherent batch. Report an out-of-scope defect
with its impact and owner rather than editing unowned files or declaring it fixed.
Re-read the repaired path and diff. Use a fresh independent adversarial reviewer
when repository acceptance requires one; the implementer cannot self-attest that
reviewer's PASS. Do not replace required independence with a list of personas.

## Verify the changed behavior

After the batch is frozen and any user test hold is released, run relevant
syntax/type checks, focused regressions and the actual production caller. Tests
must discriminate the original defect and cover meaningful success and boundary
behavior, including errors, state changes and permission denial where applicable.
Retain exact commands, source identity and outcomes. Choose checks from the
contracts, without a check-count quota.

Run the required canonical final gate at its specified candidate. Reuse applicable
unchanged evidence; rerun affected checks when code, dependencies or an unresolved
failure invalidate it. Repeat inspection or repair only when findings justify it.
Stop with an explicit blocker when a required external capability is unavailable.
Neither a loop limit nor a time budget converts incomplete work into PASS.

Use the registered shell tool for commands. Identify the target OS and shell;
Linux paths and interpreters are not Windows defaults. For example, from the
repository root, inspect candidate identity without changing it:

Windows PowerShell:

```powershell
git -C '/path/to/repo' rev-parse HEAD
```

Linux Bash:

```bash
git -C '/work/EVOKORE-MCP' rev-parse HEAD
```

Native evidence that was not collected remains PENDING; cross-platform source
review does not certify native execution.

## EVOKORE acceptance

the project verification policy is this repository's
merge authority: actual source inspection, behavioral regressions, the isolated
`npm run ci:local` build/test/smoke gate and a fresh independent reviewer PASS at
the exact source commit. Required failures block acceptance. Numeric BHS scores
and a project-supplied block-flag audit script (if installed in the target repo) are historical/advisory, not merge authorities.
a project-supplied PR validation script (if installed in the target repo) validates declarations, not runtime truth.
Preserve unresolved release acceptance in the target repository acceptance ledger (if present).

A panel can help inspect risk. `scripts/panel-review-plan.js` emits instructions
and assembles source-bound receipts; it does not execute LLMs, authenticate a
reviewer or persist evidence. The parent arranges actual review and persistence
with available authorized tools. Select reviews for the task and preserve user
requested depth; there is no automatic five-panel sequence.

## Return and persist

Return each contract's PASS/FAIL/PENDING verdict, exact evidence, defects repaired,
remaining gaps and next action. Include unperformed checks and the governing
reason. Researchers return this inline; the parent persists it once through its
authorized writer. Do not impose per-loop report files, commits or PRs. Branch,
merge, push and publication actions follow existing user authorization.
