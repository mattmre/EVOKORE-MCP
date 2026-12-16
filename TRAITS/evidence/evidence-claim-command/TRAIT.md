---
id: evidence-claim-command
version: 1
name: Claim command
work_style: evidence
subject: Verification traceability
requirement: Associate a verification claim with the exact command or observation that produced it
  and the result that supports the claim.
purpose: Make evidence reproducible and relevant to the asserted behavior.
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
  conditions: A report claims a check or observed behavior succeeded or failed.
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
      section: Commands Run
---

# Claim command

## Context

Make evidence reproducible and relevant to the asserted behavior. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Link the command, exit code and output showing malformed input was rejected.
