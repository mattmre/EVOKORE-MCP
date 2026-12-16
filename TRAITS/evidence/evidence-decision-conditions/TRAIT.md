---
id: evidence-decision-conditions
version: 1
name: Decision conditions
work_style: evidence
subject: Evidence for signoff
requirement: Keep decision conditions and pending prerequisites alongside any reported reviewer
  decision, and identify the authorized decision source.
purpose: Preserve the scope and authority of an actual signoff.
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
  conditions: A report references an approval or reviewer decision.
  exceptions:
    - Trait selection, self-assessment, repeated findings and inconclusive checks never grant
      approval.
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/ORCHESTRATION FRAMEWORK/handoff-protocol/REVIEW_CAPTURE.md
      sha256: e3a5dca7acea499a751cfe16ff0e9e360f9e74a4b4b8fe79b5919c8cf4a77fdd
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: Final Signoff
---

# Decision conditions

## Context

Preserve the scope and authority of an actual signoff. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

A review approves one source candidate subject to an unresolved platform check.
