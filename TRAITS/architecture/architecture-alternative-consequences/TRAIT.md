---
id: architecture-alternative-consequences
version: 1
name: Alternative consequences
work_style: architecture
subject: Design tradeoffs
requirement: Record the selected alternative and at least one realistic rejected alternative with
  its relevant consequence.
purpose: Preserve why the decision was made for later maintainers.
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
  conditions: A significant architectural choice is being recorded.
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

# Alternative consequences

## Context

Preserve why the decision was made for later maintainers. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

An ADR explains why an embedded store fits current concurrency better than a service.
