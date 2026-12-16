---
id: evidence-outcome-counts
version: 1
name: Outcome counts
work_style: evidence
subject: Test result accounting
requirement: Record pass, fail and skipped counts with the suite identity and outcome instead of
  reporting only a successful exit.
purpose: Expose incomplete or empty execution in test evidence.
applicability:
  phases:
    - verification
    - review
  artifact_types:
    - evidence-record
    - assessment
    - verification-report
  excluded_artifact_types:
    - binary
  conditions: A verification report summarizes test execution.
  exceptions:
    - A zero-test or skipped suite does not establish the omitted behavior.
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/ORCHESTRATION FRAMEWORK/handoff-protocol/EVIDENCE_CAPTURE.md
      sha256: 3db87a65e4a1ef30dd39121c474b3f1d881cf2110bc6b760bfb06ad9491718e1
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: Test Results
---

# Outcome counts

## Context

Expose incomplete or empty execution in test evidence. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Report twelve passed and three skipped, identifying the skipped provider cases.
