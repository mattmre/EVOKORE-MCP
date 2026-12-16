---
id: evidence-review-disposition
version: 1
name: Review disposition
work_style: evidence
subject: Finding accounting
requirement: Record each required finding's disposition and evidence reference while leaving
  unresolved findings explicitly unresolved.
purpose: Keep remediation accounting separate from a blanket positive summary.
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
  conditions: An assessment summarizes review findings and follow-up work.
  exceptions:
    - An advisory assessment cannot mint independent review signoff or official BHK review events.
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/ORCHESTRATION FRAMEWORK/handoff-protocol/REVIEW_CAPTURE.md
      sha256: e3a5dca7acea499a751cfe16ff0e9e360f9e74a4b4b8fe79b5919c8cf4a77fdd
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: Resolution
---

# Review disposition

## Context

Keep remediation accounting separate from a blanket positive summary. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

One finding links a verified fix while another stays pending with an owner.
