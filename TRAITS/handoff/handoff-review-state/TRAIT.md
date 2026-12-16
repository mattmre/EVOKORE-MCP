---
id: handoff-review-state
version: 1
name: Review state
work_style: handoff
subject: Handoff review continuity
requirement: Record the reviewer outcome and unresolved required fixes, preserving pending review as pending.
purpose: Keep a successor from treating an incomplete review as signoff.
applicability:
  phases:
    - handoff
  artifact_types:
    - handoff
    - checkpoint
    - session-report
  excluded_artifact_types:
    - binary
  conditions: Work has a requested, completed or required review.
  exceptions:
    - Existing independent review and Gate L requirements remain mandatory.
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/ORCHESTRATION FRAMEWORK/handoff-protocol/SESSION_WRAP.md
      sha256: 6fe4c61dea2af9eb6c537d43ea4f41c6ee00979219cc7905f709127ae8dfa56e
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: Review Handoff Summary
---

# Review state

## Context

Keep a successor from treating an incomplete review as signoff. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

A handoff links the review record and the two findings still unresolved.
