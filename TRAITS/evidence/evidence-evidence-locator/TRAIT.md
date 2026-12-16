---
id: evidence-evidence-locator
version: 1
name: Evidence locator
work_style: evidence
subject: Artifact references
requirement: Provide a durable artifact reference with enough identity to locate the exact log,
  capture or report behind a claim.
purpose: Let an independent reader inspect the supporting record.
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
  conditions: An assessment relies on a separately stored evidence artifact.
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
      section: Artifacts
---

# Evidence locator

## Context

Let an independent reader inspect the supporting record. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Link the exact log path and identify the relevant operation or timestamp.
