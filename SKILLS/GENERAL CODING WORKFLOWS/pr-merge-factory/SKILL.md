---
name: pr-merge-factory
description: Use when merging a sprint-sized pool of open PRs back to main after pr-manager review and a local merge-contract packet, with per-piece sign-off. Do not batch-merge without a packet.
model: sonnet
routing-task: coding
---

# PR merge factory

Use this for a sprint-sized pool of open PRs, not as a reflex on every single PR. Goal: get the work onto main, worktrees cleaned, no deferred bugs dragged forward. Nothing is merged or deleted without the user's sign-off.

This skill is the **sign-off and cadence gate**. It does not replace EVOKORE's existing PR, review, and honesty machinery. Agents must invoke those skills by name. If EVOKORE-MCP is connected, run `resolve_workflow` / `search_skills` for the names below before inventing a process.

## When to use this skill

Use when merging a sprint-sized pool of open PRs back to main after pr-manager review and a local merge-contract packet, with per-piece sign-off. Do not use as a daily merge reflex. Do not batch-merge without an analysis packet.

## Executable checklist (run these)

1. **Review the pool:** for every open PR, invoke pr-manager skill and invoke orch-review skill. Remediate review findings or mark the PR blocked. A PR is "handled" only when review is clean or leftover work is an explicit user decision.
2. **Local gate (canonical):** invoke pr-manager skill and run the target repository's canonical local build/test gate. Hosted CI is not a merge blocker if local verification is the project policy.
3. **Packet:** produce the Phase 3 analysis packet with local merge-contract declarations per piece (`EVIDENCE:`, `SMOKE:`, `DEFERRED_SCOPE:`). Wait for per-piece sign-off. Do not batch-merge on a verbal "go." Numeric quality scores are not merge authority.
4. **Merge:** only signed-off pieces. Prefer the easy-call subgroup first. Cleanup (branches, worktrees, local copies) is a **separate** signed-off pass — propose deletions, do not delete until sign-off.
5. **Pool validation:** after the sprint lands, invoke arch-aep-runner skill and invoke brutal-honesty-validation skill, then invoke triage-bug skill for leftover debt.

## Compose with these EVOKORE skills (required)

Do not re-invent review, reporting, or validation. Call these:

| Phase | Invoke | Why |
|---|---|---|
| 1 Review | invoke pr-manager skill | Outstanding-PR sweep and comment remediation |
| 1 Review | invoke orch-review skill | Risk-trigger detection and reviewer routing |
| 1 Review | invoke security-review skill | Required when the risk table names auth, secrets, crypto, or prompt injection |
| 1–3 Packet | invoke brutal-honesty-validation skill | Inspection loops and anti-scaffold checks. Feeds the local merge-contract packet. |
| 1–3 Packet | your project merge contract | Sole merge contract: local PASS/FAIL build + tests, fresh independent review, human approval, and `EVIDENCE:` / `SMOKE:` / `DEFERRED_SCOPE:` declarations. |
| 1 Review | invoke verification-quality skill | Evidence-backed assessment of what the tests actually prove. A numeric score is not merge authority. |
| 2 Plan | claims | Worktree contention when agents share the repo. Do not cite an auto-resolve rate. |
| 5 Pool | invoke arch-aep-runner skill | Local slice review so deferred bugs are not dragged into the next worktrees. |
| 5 Pool | invoke brutal-honesty-validation skill | Sprint-end honesty check. Local PASS/FAIL gate plus fresh review. A numeric score is not the gate. |
| After findings | invoke triage-bug skill | Turn deferred debt into a triage artifact. Do not silently drop it. |

Out of scope for this factory: cutting release tags or publishing packages (handle those in a dedicated release workflow with separate operator approval).

## Hard rules

- Never merge a PR that has not been reviewed through the compose table above.
- If review agents already flagged fixes, those must be remediated before the PR is "good to go."
- Never delete files, branches, worktrees, or machine-local copies without explicit sign-off.
- Work may live on GitHub **and** on local machines (desktop, laptop, other hosts). Those copies can contend with open PRs. Check them. Do not assume GitHub is the only source.
- The user usually commits or opens a PR rather than leaving work only on a machine. Still verify.
- Produce an analysis packet and wait for per-piece sign-off. Do not batch-merge on a verbal "go."
- `pr-manager` says "merge smartly" after review. That means **prepare** the merge. This factory still owns the merge button: no merge without per-piece sign-off.
- A green test suite is not evidence. Packet claims need `EVIDENCE:` / `SMOKE:` per the local merge contract.
- Do not present scaffold as complete. Incomplete work may stay only if the packet labels it incomplete.

## Phase 1 — Review every open PR in the pool

For each open PR that is unreviewed or has unremediated review findings:

1. Run `orch-review` on the PR. Apply `pr-manager` risk routing. Block merge (in the packet) when the risk table says **Block Merge? Yes**.
2. Assign review (lint, error checks, good order, tests if present). Invoke verification-quality skill for that evidence-backed assessment. Do not treat its score as a merge gate.
3. Record any gap against the local merge contract. If fixes are required, remediate or mark blocked with the exact gap. Numeric scores are not merge authority.
4. If the PR has no Gemini (or equivalent independent) review, `pr-manager` requires one before it is handled.
5. Sweep for technical deferment / debt / unwired features and add those to ARCH-AEP findings (`pr-manager` §3). Do not wait for Phase 5 to notice them.
6. A PR is "handled" only when review is clean or the leftover is an explicit user decision.

Do not start the merge plan until every PR in the chosen pool is handled.

## Phase 2 — Merge plan

Build one plan for the pool:

- Easy include
- Easy exclude / park
- Subsumed by a later PR (do not double-land)
- Needs cherry-pick
- Other (conflict with local worktrees, stale base, dependabot, docs-only, etc.)

Split into **easy-call** and **hard-call** subgroups.

Hard-call PRs get a sub-analysis: deep code introspection (`brutal-honesty-validation` loops), validate, name any cherry-picks, name the analysis project if one is required (dedicated deep-analysis research lane). Check worktrees and machine-local copies (`agentic-jujutsu` claims if concurrent writers exist).

## Phase 3 — Analysis packet (required before any merge)

For each piece, report:

- What it is
- Pros / cons of landing it now
- Recommendation (merge / park / cherry-pick / needs analysis)
- Risks (including contention with machine-local work)
- Whether cleanup would delete anything (if yes, it is blocked until sign-off)
- **Evidence block (local merge contract)** (required, even on easy-call):
  - `EVIDENCE:` runtime proof, not "tests passed"
  - `SMOKE:` smoke result or explicit "not run, reason"
  - `DEFERRED_SCOPE:` anything not actually done
  - Invoke verification-quality skill when tests exist, and record what they proved. A numeric score does not waive a failing local merge-gate check.
- Reviewer routing used (security / DBA / architecture / none) and whether that review landed

Present the packet to the release operator (or lead reviewer in a 1:1). They sign off individual pieces.

## Phase 4 — Safe merge

Only merge pieces with sign-off. Prefer the easy-call subgroup first. Hard-call pieces follow their analysis project, then close and safe-merge.

After signed-off merges, cleanup (branches, worktrees, local copies) is a **separate** pass. Propose deletions. Do not delete until sign-off.
When the repo has many worktrees, local-only branches or run/evidence folders, invoke the `repo-sprawl-merge-cleanup` skill for that pass (catalog, absorption proof, preserve, then reviewed lists approved by count).

## Phase 5 — Pool validation (after the sprint lands)

When a larger pool has been committed to main:

1. Run `arch-aep-runner` against the repo's ARCH-AEP docs (`core/arch/` or equivalent).
2. Run `brutal-honesty-validation` at pool scope. Use local PASS/FAIL gate and fresh independent review (run any project-supplied PR-body and block-flag validators if configured in the target repo).
3. File leftover debt through `github-triage` / `triage-bug` so it becomes labeled issues + agent briefs, not a verbal "we'll get to it."

This is a sprint-end / monthly-cap step, not a per-PR step. It is what stops deferred bugs from being dragged into the next worktrees.

## Cadence

Default: one- or two-week sprints, monthly cap. Do not turn this into a daily merge reflex. Once the cadence is proven, a scheduled routine can run Phase 1 inventory automatically. The sign-off and delete gates stay human.

## Roles (Multi-Agent / Cross-Model Team)

- **Triage Reviewer:** Phase 1 reviews and merge-plan draft using `pr-manager` and `orch-review`.
- **Deep Code Inspector:** Hard-call code introspection using `brutal-honesty-validation` and independent cross-model validation (`cross-model-software-factory`).
- **Research Analyst:** Deep-dive analysis writeups when a hard-call PR requires architecture or dependency investigation.
- **Release Operator (Human):** Assigns the PR pool, reviews analysis packets, and holds exclusive merge, close, and cleanup approval authority.
