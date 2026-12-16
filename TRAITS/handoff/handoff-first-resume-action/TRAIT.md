---
id: handoff-first-resume-action
version: 1
name: First resume action
work_style: handoff
subject: Continuation instructions
requirement: State the first concrete resume action and its prerequisites, separating it from later
  optional work.
purpose: Reduce ambiguity at the start of the next session.
applicability:
  phases:
    - handoff
  artifact_types:
    - handoff
    - checkpoint
    - session-report
  excluded_artifact_types:
    - binary
  conditions: A handoff leaves work incomplete or verification deferred.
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
      section: Next Steps
---

# First resume action

## Context

Reduce ambiguity at the start of the next session. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Read the named failure log and rerun the affected command after the config fix.
