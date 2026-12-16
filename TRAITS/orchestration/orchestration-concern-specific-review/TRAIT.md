---
id: orchestration-concern-specific-review
version: 1
name: Concern-specific review
work_style: orchestration
subject: Review task decomposition
requirement: Give each parallel review responsibility a distinct concern and common source target
  while retaining required independent analysis.
purpose: Reduce duplicated review effort without compressing expertise.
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
  conditions: A permitted review plan uses multiple review responsibilities.
  exceptions:
    - Traits never replace required panel questions, debate, depth, quorum or independent reviewers.
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/WSHOBSON PLUGINS/agent-teams/task-coordination-strategies/SKILL.md
      sha256: a08663a95986930421cc96bf38a379a167720faa8e03ff896c78b8f35b5a1307
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: By Concern
---

# Concern-specific review

## Context

Reduce duplicated review effort without compressing expertise. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

A reliability review and API compatibility review inspect the same candidate through distinct lenses.
