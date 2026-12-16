---
id: handoff-completed-versus-pending
version: 1
name: Completed versus pending
work_style: handoff
subject: Progress accounting
requirement: Separate completed outputs from in-progress work and unstarted tasks with evidence
  links for completed claims.
purpose: Keep work status from being inferred from narrative tone.
applicability:
  phases:
    - handoff
  artifact_types:
    - handoff
    - checkpoint
    - session-report
  excluded_artifact_types:
    - binary
  conditions: A session report describes more than one work item or phase.
  exceptions: []
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/ORCHESTRATION FRAMEWORK/handoff-protocol/SKILL.md
      sha256: 444bee0c30547219fe23ae5f07542871cdc585ba59c16f29f0cd49325db9f3c9
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: Overview
---

# Completed versus pending

## Context

Keep work status from being inferred from narrative tone. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Mark source authoring complete and runtime verification pending.
