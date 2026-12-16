---
id: evidence-failure-preservation
version: 1
name: Failure preservation
work_style: evidence
subject: Evidence history
requirement: Keep the failing attempt and its source identity when recording a later corrected
  attempt, and explain the change between them.
purpose: Preserve the diagnostic and acceptance history.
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
  conditions: A failed check is rerun after a correction.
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
      section: Full Output (if applicable)
---

# Failure preservation

## Context

Preserve the diagnostic and acceptance history. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Link both the schema rejection failure and the later passing attempt after the fix.
