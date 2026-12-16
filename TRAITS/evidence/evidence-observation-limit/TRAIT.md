---
id: evidence-observation-limit
version: 1
name: Observation limit
work_style: evidence
subject: Claim boundaries
requirement: State the observed environment and the material unobserved behavior that limits a conclusion.
purpose: Keep local or partial evidence from implying broader acceptance.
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
  conditions: Evidence covers only a subset of platforms, consumers or runtime paths.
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
      section: Secondary Verification
---

# Observation limit

## Context

Keep local or partial evidence from implying broader acceptance. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

A local mock result does not establish live-provider behavior.
