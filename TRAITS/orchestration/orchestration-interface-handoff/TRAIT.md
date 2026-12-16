---
id: orchestration-interface-handoff
version: 1
name: Interface handoff
work_style: orchestration
subject: Integration contract
requirement: Describe the produced interface, its consumer and how contract changes will be
  communicated before independent implementations diverge.
purpose: Make component integration a named responsibility.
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
  conditions: Parallel tasks exchange data, types, files or APIs.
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

# Interface handoff

## Context

Make component integration a named responsibility. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

The catalog producer names required metadata and tells the runtime owner before changing it.
