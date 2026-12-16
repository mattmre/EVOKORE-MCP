---
id: orchestration-file-ownership
version: 1
name: File ownership
work_style: orchestration
subject: Parallel edit boundaries
requirement: Assign an explicit file or module owner for each concurrent implementation
  responsibility and identify shared read-only contracts.
purpose: Make edit boundaries visible before parallel work begins.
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
  conditions: A plan includes concurrently editing workers.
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
      section: By File Ownership
---

# File ownership

## Context

Make edit boundaries visible before parallel work begins. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

One worker owns the runtime, another the catalog, and neither edits the shared contract.
