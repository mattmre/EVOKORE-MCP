---
id: architecture-decision-reversibility
version: 1
name: Decision reversibility
work_style: architecture
subject: Design evolution
requirement: Describe the migration or replacement cost of the chosen design and the signal that
  would justify revisiting it.
purpose: Make long-term lock-in visible without predicting a fixed future.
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
  conditions: A design choice affects persistent data, public interfaces or provider coupling.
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
      section: 3. ADR Lifecycle
---

# Decision reversibility

## Context

Make long-term lock-in visible without predicting a fixed future. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Revisiting a single-node queue requires a named concurrency threshold and data migration.
