# Cross-Model Software Factory — Tier & Model Allocation Matrix

This reference maps cognitive roles to model tiers without hardcoding any vendor or proprietary model release. Substitute the strongest available models from **distinct provider families** (e.g., Family A, Family B, Family C, Family D) in your environment.

## Role-to-Tier Mapping

| Tier | Role | Reasoning Profile | Write Scope | Mandatory Independence Rule |
|---|---|---|---|---|
| **Tier 0** | Supreme Advisor / Architect / Final Judge | Highest reasoning depth (Frontier High/Max) | Read-only on product code during adjudication; writes only specs, ADRs, adjudication reports, and work-package manifests | Must not be the sole author of the code it adjudicates |
| **Tier 1** | Council Seat (3+ seats) | Frontier Medium–High across **>=3 distinct model families** | Read-only (produces blind `R0` audits, `R1` counter-inspections, `R2`/`R3` convergence verdicts) | One distinct model family per seat; no duplicate-family seats |
| **Tier 2** | Orchestrator / Wave Coordinator | Strong tool-use + planning reliability (Frontier High) | Owns canonical backlog/kanban, branch integration, small direct review fixes, and delegation contracts | Never waives Tier 4 cross-model validation |
| **Tier 3** | Parallel Implementer / Discovery Swarm | Cost-tiered or high-throughput models (Medium/High or fast workhorse models) | Strictly disjoint worktree/branch or owned file paths per worker | Lower-tier outputs are **never** self-certified; 100% pass through Tier 4 |
| **Tier 4** | Adversarial Cross-Model Validator / Tester | Frontier Medium–High from a **different family** than Tier 3 author | Read-only during review (may run isolated tests/linters/scans on build host); writes only structured verdict + evidence | Family B validates Family A; critical/release gates add Family C |

## Recommended Cross-Validation Pairings

When operating with 3 model families (**A**, **B**, **C**):
- **Design & Board Counter-Inspection:** Family A drafts plan -> Families B and C independently counter-inspect before implementation starts.
- **Wave Execution:**
  - Shard 1 implemented by Family A -> validated by Family B.
  - Shard 2 implemented by Family B -> validated by Family C.
  - Shard 3 implemented by Family C (or fast Family D) -> validated by Family A.
- **Release Gate Sign-Off:** All 3 families (A, B, C) inspect the exact candidate SHA + build-host test/pack receipts and issue independent `PASS` / `FAIL` verdicts before human approval.

## Escalation Triggers

| Condition | Action |
|---|---|
| Validator finds blocking defect (`S0` or `S1`) | Return to Tier 2/3 for targeted fix on new commit SHA -> spawn **fresh** Tier 4 validator (`VAL-R2`) |
| Two validation rounds fail on the same defect | Escalate to Tier 0 Advisor to diagnose architectural root cause before attempting a third fix |
| Council seats deadlock after `R2` | Record explicit dissent positions with trade-offs; escalate concrete decision to Human Operator |
| Build host / CI gate fails for environmental reason (e.g., offline DNS, missing token) | Keep that check explicitly **OPEN** in the receipt; never mark it PASS; report exact blocker to Human Operator |
| Provider hits rate limit or outage | Preserve receipts/checkpoints, split remaining wave into smaller batches, re-assign to another eligible family while preserving cross-family validation |
