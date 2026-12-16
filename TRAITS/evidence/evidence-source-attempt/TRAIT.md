---
id: evidence-source-attempt
version: 1
name: Source attempt
work_style: evidence
subject: Evidence identity
requirement: Attach the source revision, relevant local changes and attempt identity to a result so
  later changes cannot silently inherit it.
purpose: Keep results tied to the candidate actually observed.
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
  conditions: Evidence is recorded for work that may change before review or release.
  exceptions: []
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/ORCHESTRATION FRAMEWORK/handoff-protocol/EVIDENCE_CAPTURE.md
      sha256: 3db87a65e4a1ef30dd39121c474b3f1d881cf2110bc6b760bfb06ad9491718e1
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: Task
---

# Source attempt

## Context

Keep results tied to the candidate actually observed. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

A result records the tested tree and attempt identifier beside its log.
