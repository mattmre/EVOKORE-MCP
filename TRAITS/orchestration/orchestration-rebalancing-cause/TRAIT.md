---
id: orchestration-rebalancing-cause
version: 1
name: Rebalancing cause
work_style: orchestration
subject: Workload adjustment
requirement: Reassign or split work based on an observed idle, blocked or overloaded responsibility
  and communicate the new ownership.
purpose: Keep rebalancing tied to current workload evidence.
applicability:
  phases:
    - planning
    - orchestration
  artifact_types:
    - work-item
    - dispatch-plan
    - workflow
  excluded_artifact_types:
    - binary
  conditions: A coordinator considers moving work between active workers.
  exceptions:
    - Delegation remains subject to the user and host's existing authorization.
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/WSHOBSON PLUGINS/agent-teams/task-coordination-strategies/SKILL.md
      sha256: a08663a95986930421cc96bf38a379a167720faa8e03ff896c78b8f35b5a1307
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: Rebalancing Steps
---

# Rebalancing cause

## Context

Keep rebalancing tied to current workload evidence. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Move an unstarted docs task to an idle owner after confirming its edit boundary.
