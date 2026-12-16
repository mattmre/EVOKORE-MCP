---
id: architecture-decision-drivers
version: 1
name: Decision drivers
work_style: architecture
subject: Design criteria
requirement: List the concrete constraints driving a significant design choice before comparing solutions.
purpose: Keep solution comparison tied to the actual problem.
applicability:
  phases:
    - planning
    - design
  artifact_types:
    - design-document
    - source-code
    - api-contract
  excluded_artifact_types:
    - generated-code
    - binary
  conditions: A design decision has multiple plausible implementations.
  exceptions: []
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/WSHOBSON PLUGINS/documentation-generation/architecture-decision-records/SKILL.md
      sha256: b293a3da89750f566f93522eca9ea542473441216ca7d4b94fad8525e34f63d6
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: "Template 1: Standard ADR (MADR Format)"
---

# Decision drivers

## Context

Keep solution comparison tied to the actual problem. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Compare storage choices using transaction needs and operational constraints.
