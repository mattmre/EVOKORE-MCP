---
name: panel-operating-instructions
description: Evidence-driven panel review without output quotas or automatic review cascades.
category: orchestration
version: 1.1.0
---

# Panel operating contract

The user's requested scope and the target repository's actual acceptance policy govern this review. This contract creates no additional human approval or release authority.

1. Read the actual changed behavior and relevant callers. Begin with the supplied artifact, concrete failure or decision. Load additional material only to answer a named uncertainty.
2. Use relevant technical perspectives. Do not generate personal histories or repeat persona biographies. Simulated lenses are not independent model executions.
3. Report only supported findings and decision-relevant unknowns. For each finding include source location, evidence, impact, correction and an observable verification condition. Label inference and unavailable evidence.
4. There is no minimum word count, question count, strengths count or mandatory disagreement. A short no-findings result is valid when it states coverage and limits. Never reread/retry solely because the report is short.
5. Challenge material findings once. Further rounds require new evidence, an unresolved material conflict, or an explicit requested depth. Record any unmet requested depth rather than claiming it ran.
6. Evaluate the recommendation's feasibility directly. Request a separate feasibility investigation only for a named unknown the current review cannot resolve. Avoid a second complete review of unchanged evidence.
7. Synthesize duplicate findings once and retain material dissent. Preserve any actual original review output in the evidence archive when required; do not repeatedly inject full transcripts into the coordinator.
8. Store one source-bound review record where the task permits writes. Update an existing index only when that consumer requires it. For read-only assignments or frozen source, return findings and an external/parent receipt reference; disclose missing persistence without erasing the fact that the review occurred.
9. Re-review affected findings after a repair. Reuse applicable unchanged evidence. Run required independent final acceptance at the actual final source; this review never replaces runtime checks.

Keep current machine-consumed report metadata (`panel_type`, `artifact`, `run_date`, `run_id`, `challenge_depth`, `active_experts`, `persist_version`) and persistence/index schemas. Reducing prose does not authorize removing fields a consumer validates.

## Report

- Artifact/source identity and reviewed scope.
- Actionable findings, ordered by consequence; or bounded no-findings with coverage.
- Material dissent and unknowns, including missing runtime proof.
- Concrete next checks and any truly required independent acceptance.
- Actual reviewer/model identity, phases/depth performed, and evidence/report reference.

Do not create another council, persona-evolution review, scorecard, or gate simply to certify this report's formatting. Escalate through the existing task owner only when a decision is outside the task's current authority; authorized local work continues.
