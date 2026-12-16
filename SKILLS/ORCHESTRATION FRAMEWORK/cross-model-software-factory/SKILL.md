---
name: cross-model-software-factory
version: 1.0.0
category: Orchestration Framework
description: Multi-tier cross-model software factory for designing, building, and adversarially validating complex software across distinct AI model families using advisory/judge tiers, multi-round councils, disjoint worker swarms, and mandatory cross-family validation rounds.
tags:
  - software-factory
  - cross-model
  - orchestration
  - council
  - adversarial-validation
  - devops
---

# Cross-Model Software Factory

A structured DevOps operating model for driving continuous software improvement and high-confidence releases using **multiple distinct AI model families** organized into explicit cognitive tiers, iterative convergence rounds, and mandatory cross-family verification.

## Core Thesis

Single-model loops suffer from correlated blind spots: the same model that writes a subtle defect or omits a boundary check tends to rationalize it during review. A **Cross-Model Software Factory** breaks correlated failure modes by separating **advisory design**, **multi-model council review**, **orchestration**, **parallel implementation**, and **adversarial cross-family validation** into distinct tiers backed by deterministic enforcement gates and explicit human merge authority.

## When to Use

- Multi-module feature campaigns, architecture overhauls, or production-readiness pushes.
- Security, compliance, data-integrity, or release-candidate qualification where silent regressions are unacceptable.
- High-throughput parallel development where fast or lower-tier models execute bounded implementation shards while higher-reasoning models design, adjudicate, and verify.
- Deep repository audits requiring empirical convergence across multiple rounds before engineering sprints begin.

Do **not** invoke a full multi-tier factory for trivial one-file fixes, typos, or self-contained single-function edits; use targeted single-pass workflows (`orch-plan`, `orch-tdd`, `orch-review`) instead.

---

## The Five-Tier Architecture

Assign roles by **cognitive duty** and **provider diversity**, never by raw agent count. See `references/tier-matrix.md` for full role mappings and escalation rules.

### Tier 0 — Supreme Advisory, Architecture & Final Adjudication
- **Model class:** Highest-reasoning tier (1–2 frontier model families).
- **Responsibilities:**
  - Define system invariants, bounded contexts, threat models, and acceptance contracts before implementation waves start.
  - Serve as **Final Adjudicating Judge** after multi-round discovery or council convergence.
  - Reconcile conflicting findings across models, filter `REFUTED` and `DUPLICATE` claims, classify **Current Severity** vs. **Potential/Latent Severity**, and emit a single-owner wave backlog (`JUDGED-WORK-PACKAGES.json`).
- **Hard constraint:** When acting as Adjudicator/Judge, stay **strictly read-only on product source code, tests, migrations, and tracked boards**; write only contracted adjudication reports and work-package manifests.

### Tier 1 — Multi-Model Council & Counter-Inspection
- **Model class:** 3+ distinct model families (1 seat per family — never same-family rubber-stamping).
- **Responsibilities:**
  - Challenge architecture proposals, production roadmaps, and proposed factory boards **before** implementation waves launch ("counter-inspect the board").
  - Run structured convergence rounds (`R0` blind assessment -> `R1` open-tension resolution -> `R2` peer-proof cross-check -> `R3` final convergence or explicit dissent).
  - Assign each council seat a distinct analytical lens (e.g., Architecture/Invariants, Security/Data Integrity, Operations/Testing/UX) so lenses overlap at boundaries without duplicating effort.

### Tier 2 — Orchestrator & Wave Coordinator
- **Model class:** High-capability coordinator (can be a frontier model with strong tool-use discipline).
- **Responsibilities:**
  - Maintain the single canonical backlog/kanban and evidence ledger.
  - Partition work into **Single-Owner Cross-Shard Work Packages** with strictly disjoint file/module ownership and isolated git worktrees/branches.
  - Author self-contained **Delegation Contracts** before launching any worker (objective, epoch/base SHA, owned paths, forbidden paths, required verification commands, output format). Send targeted evidence pointers — never dump full parent chat history.
  - Integrate verified branches in dependency order and resolve trivial review nits directly rather than burning another delegation cycle.

### Tier 3 — Parallel Implementer & Discovery Swarms
- **Model class:** High-throughput, cost-tiered workers (including faster or lower-reasoning models for well-specified shards).
- **Responsibilities:**
  - Execute bounded discovery audits (producing atomic JSONL finding records with `file:line`, reproduction, and current/potential severity) or bounded implementation work packages in isolated worktrees.
  - Run fast local syntax/unit checks on touched files and report exact commit SHAs, changed files, and test output.
- **Iron rule for lower-tier models:** Fast/lower-tier models are valuable execution workhorses **only when given crisp specifications** and **never allowed to self-certify**. Every output from a lower-tier worker must pass independent higher-tier cross-model validation before integration.

### Tier 4 — Independent Cross-Model Validation & Verification
- **Model class:** Distinct model family from the implementer/author (mandatory cross-family rule).
- **Responsibilities:**
  - Perform adversarial code review, invariant checking, edge-case testing, PII/secret scanning, and documentation-vs-runtime accuracy audits at the exact candidate commit SHA.
  - Execute iterative validation rounds (`VAL-R1 -> Fix -> VAL-R2 -> Fix -> VAL-R3 Sign-Off`).
  - Offload heavy builds, full test suites, container/packaging smokes, and release gates to dedicated CI/build hosts so the interactive coordinator workstation remains responsive.

---

## Round-Driven Execution Lifecycle

```
Phase 0: Ground-Truth Baseline & Governance Check
   |   (verify HEAD, dirty state, open PRs, active debt/blockers, clean base SHA)
   v
Phase 1: Multi-Model Council & Board Counter-Inspection (Tier 0 + Tier 1)
   |   R0 Blind Audit -> R1 Counter-Inspect Board -> R2 Proof Cross-Check -> R3 Lock Plan
   v
Phase 2: Deep Discovery / Spec Convergence [Optional for large audits] (Tier 3 + Tier 4 + Tier 0)
   |   Sharded discovery rounds R1..Rn -> 100% cross-model validation -> Track S0 decay curve
   |   Tier 0 Judge filters REFUTED/DUPLICATE -> Emits single-owner JUDGED-WORK-PACKAGES.json
   v
Phase 3: Disjoint Implementation Waves (Tier 2 -> Tier 3)
   |   Wave k: parallel worktrees with disjoint file ownership + deterministic unit tests
   v
Phase 4: Adversarial Cross-Model Validation Loop (Tier 4)
   |   VAL-R1 (Family B audits Family A) -> Blocking findings fixed on new SHA
   |   -> Fresh VAL-R2 (new reviewer context, never reused stale thread) -> ... -> PASS
   v
Phase 5: Canonical Local/CI Gate & Multi-Model Release Sign-Off (Tier 4 + Tier 1 + Human)
   |   Run full test/build/pack/smoke suite at exact candidate SHA on build host
   |   Unanimous cross-model PASS + clean diff + evidence receipt -> Human merge/tag approval
```

See `references/round-templates.md` for copy-pasteable delegation contracts, JSONL finding schemas, and adjudication templates.

---

## Non-Negotiable Factory Rules

1. **Cross-Family Validation Mandate:** Model Family A never certifies Model Family A's own work. Every implementation shard or audit slice must be validated by at least one distinct model family; release candidates require 2–3 distinct families.
2. **Fresh Reviewer Context on Every Re-Check:** Never re-verify fixes by continuing an old reviewer conversation anchored to prior assumptions. Launch a fresh validator instance with the exact new commit SHA, prior findings, and fix diff.
3. **Evidence Bound to Exact Commit SHA:** Every `PASS` or `FAIL` receipt names the exact git commit SHA, commands executed, and observed outputs. Any subsequent edit (even a changelog line) invalidates prior acceptance until re-checked on the new SHA. Never claim verification before it actually completes.
4. **Human Authority Boundary:** Models advise, design, implement, test, and issue `PASS`/`FAIL` verdicts. **Humans retain exclusive authority** over merges to protected branches, tags, public releases, live infrastructure changes, and permanent deletions. No numeric score or model consensus overrides human sign-off.
5. **Two-Plane Separation (Advisory vs. Enforcement):** Advisory model judgments never weaken or bypass deterministic enforcement gates (compilers, typecheckers, test suites, secret/PII scanners, schema validators, hygiene gates). If a required check cannot run in the current environment, record it as **OPEN** — never fabricate a pass.
6. **Empirical Saturation & Stop-Loss:** Track finding counts across rounds (`R1 -> R2 -> R3 -> R4`, especially active `S0` and latent `S1/S2 -> S0` escalations). Stop discovery rounds once critical findings decay asymptotically toward zero (e.g., >=85% drop from R1 and 0 new `S0`s across >=90% of shards). Cap validation retries and escalate to Tier 0/Human if the same blocker recurs twice without a new hypothesis.
7. **Single-Owner Disjoint Writes & Reversible Custody:** Two concurrent writers never edit the same file in the same wave. Never silently delete branches, worktrees, or local files — preserve uncommitted operator work and move obsolete items to reversible quarantine with exact path/count inventories until approved.
8. **Capacity & Quota Resilience:** When a provider hits rate limits or outages, preserve partial artifacts and job IDs, split the remaining queue into smaller waves, and route to another eligible model family without dropping cross-model verification.
9. **Anti-Sprawl Discipline:** Maintain one canonical backlog/ledger per campaign. Do not copy identical status summaries into five overlapping markdown files.

---

## Severity & Escalation Rubric

Every finding emitted during discovery or validation must carry **two** severities:
- **Current Severity (`S0`–`S3`):** Impact under today's default configuration and code paths.
- **Potential / Latent Severity (`S0`–`S3`):** Impact when adjacent features, scale, migrations, multi-tenancy, or error paths activate.

| Grade | Meaning | Wave Priority |
|---|---|---|
| `S0` | Security/data-loss/corruption/broken-auth/secret-leak/false-claim release blocker | `P0` — blocks wave/release immediately |
| `S1` | Functional failure, silent truncation, race condition, broken public docs/install | `P0` or `P1` — must fix before release |
| `S2` | Edge-case defect, portability gap, missing regression test | `P1` or `P2` — scheduled in wave backlog |
| `S3` | Minor maintainability, clarity, or polish nit | `P2` / backlog — never blocks release |

Any finding with `Potential Severity == S0` must be explicitly triaged by Tier 0 before release so latent failure bombs are not buried in low-priority buckets.

---

## Anti-Patterns to Reject

- **Same-family self-review:** Having a model (or another instance of the exact same model family) rubber-stamp its own PR and calling it "cross-model validation."
- **Premature victory claims:** Writing "verified at tagged commit" in release notes or changelogs before CI/validation actually finishes at that exact SHA.
- **Unscoped swarm blasts:** Spawning 10 workers into the same checkout without disjoint path ownership, creating merge chaos and lost edits.
- **Metric theater:** Computing invented weighted "truth scores" to declare automated merge readiness while ignoring an open blocking defect.
- **Polling loops:** Busy-waiting on background agents or builds instead of advancing independent work or waiting for completion notifications.

## Related Skills

- `master-workflow-555` — Structured 5-step execution discipline for individual workers and bounded tasks.
- `panel-of-experts` — Domain-specific multi-persona review lenses that complement (but never replace) independent cross-model PASS/FAIL verification.
- `brutal-honesty-validation` — Evidence-first verification and honest status reporting rules.
- `compound-lesson-capture` — Promoting verified factory findings and post-wave lessons into durable repo rules and skills.
- `merge-campaign` — Safely integrating multi-branch / multi-worktree outputs back into `main`.
