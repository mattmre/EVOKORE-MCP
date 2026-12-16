---
id: evidence-primary-versus-supporting
version: 1
name: Primary versus supporting
work_style: evidence
subject: Evidence relevance
requirement: Distinguish direct evidence of an acceptance condition from supporting checks and
  explain what each result establishes.
purpose: Keep a successful ancillary check from standing in for the behavior under review.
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
  conditions: A report combines behavioral checks, type checks or lint results.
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
      section: Primary Verification
---

# Primary versus supporting

## Context

Keep a successful ancillary check from standing in for the behavior under review. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

A type check supports source consistency while a functional case proves the response shape.
