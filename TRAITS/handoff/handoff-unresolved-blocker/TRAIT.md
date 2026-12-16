---
id: handoff-unresolved-blocker
version: 1
name: Unresolved blocker
work_style: handoff
subject: Handoff blockers
requirement: Describe each unresolved blocker with the missing evidence or dependency and the action
  needed to clear it.
purpose: Make blocking state actionable for the next owner.
applicability:
  phases:
    - handoff
  artifact_types:
    - handoff
    - checkpoint
    - session-report
  excluded_artifact_types:
    - binary
  conditions: A handoff includes an incomplete requirement or failed check.
  exceptions: []
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/ORCHESTRATION FRAMEWORK/handoff-protocol/SESSION_WRAP.md
      sha256: 6fe4c61dea2af9eb6c537d43ea4f41c6ee00979219cc7905f709127ae8dfa56e
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: Risks / Issues
---

# Unresolved blocker

## Context

Make blocking state actionable for the next owner. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

A missing fixture blocks the scenario until the named input is supplied.
