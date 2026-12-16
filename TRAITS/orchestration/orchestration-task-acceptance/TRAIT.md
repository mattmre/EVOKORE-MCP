---
id: orchestration-task-acceptance
version: 1
name: Task acceptance
work_style: orchestration
subject: Dispatch clarity
requirement: Include an observable completion condition and the intended evidence source in a
  delegated work item.
purpose: Give workers and reviewers a shared definition of the deliverable.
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
  conditions: A coordinator creates or revises a work item.
  exceptions: []
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/WSHOBSON PLUGINS/agent-teams/task-coordination-strategies/SKILL.md
      sha256: a08663a95986930421cc96bf38a379a167720faa8e03ff896c78b8f35b5a1307
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: Task Description Best Practices
---

# Task acceptance

## Context

Give workers and reviewers a shared definition of the deliverable. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

The task names the new rejection behavior and the planned integration case.
