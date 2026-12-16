---
id: orchestration-critical-path
version: 1
name: Critical path
work_style: orchestration
subject: Coordination priorities
requirement: Identify the longest blocking chain and the next unresolved item on it when allocating attention.
purpose: Direct coordination effort toward the work limiting completion.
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
  conditions: A task graph has multiple chains or blocked integration work.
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

# Critical path

## Context

Direct coordination effort toward the work limiting completion. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Resolve the schema contract before adding another independent documentation task.
