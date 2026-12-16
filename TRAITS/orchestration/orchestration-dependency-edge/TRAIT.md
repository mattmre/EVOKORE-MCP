---
id: orchestration-dependency-edge
version: 1
name: Dependency edge
work_style: orchestration
subject: Task graph correctness
requirement: Add a dependency edge only when the successor needs a concrete predecessor output, and
  name that output.
purpose: Keep parallel work unblocked where there is no real dependency.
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
  conditions: A workflow defines ordering between tasks.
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
      section: Principles
---

# Dependency edge

## Context

Keep parallel work unblocked where there is no real dependency. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Integration depends on the exported schema file rather than a general related-task label.
