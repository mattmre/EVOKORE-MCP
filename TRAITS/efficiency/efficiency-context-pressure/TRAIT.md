---
id: efficiency-context-pressure
version: 1
name: Context pressure
work_style: efficiency
subject: Context planning
requirement: Use measured context occupancy and growth to choose a smaller relevant briefing or
  checkpoint before a major new work unit.
purpose: Manage finite context while preserving information needed for correctness.
applicability:
  phases:
    - planning
    - implementation
    - optimization
  artifact_types:
    - source-code
    - workflow
    - performance-report
  excluded_artifact_types:
    - generated-code
    - binary
  conditions: A workflow plans additional work in a session nearing its context limit.
  exceptions:
    - Do not compress required panel depth, source evidence or task constraints to meet a budget.
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/ORCHESTRATION FRAMEWORK/commands/context-budget/SKILL.md
      sha256: b427483512071ba05fb9ac8c283fa1f38893514adbb7cc4a5c896c22734f1fee
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: Metrics
---

# Context pressure

## Context

Manage finite context while preserving information needed for correctness. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Checkpoint current evidence and carry only the next task's relevant context.
