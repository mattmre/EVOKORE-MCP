---
id: orchestration-scope-exclusions
version: 1
name: Scope exclusions
work_style: orchestration
subject: Delegated scope
requirement: State the work item's allowed responsibility and explicit out-of-scope actions so the
  worker can resolve routine choices within it.
purpose: Reduce accidental expansion of delegated work.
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
  conditions: A task could plausibly spill into related modules or operational actions.
  exceptions:
    - A scope description does not grant permissions or override existing approval requirements.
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

# Scope exclusions

## Context

Reduce accidental expansion of delegated work. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

A source-authoring task excludes provider calls, installation and deployment.
