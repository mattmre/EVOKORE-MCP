---
id: implementation-boundary-adapter
version: 1
name: Boundary adapter
work_style: implementation
subject: External data conversion
requirement: Convert external representations at a named adapter boundary and pass domain-shaped values inward.
purpose: Keep transport details out of business decisions.
applicability:
  phases:
    - implementation
  artifact_types:
    - source-code
    - configuration
  excluded_artifact_types:
    - generated-code
    - binary
  conditions: The change reads data from an external API, file format, database driver or process.
  exceptions: []
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/WSHOBSON PLUGINS/backend-development/architecture-patterns/SKILL.md
      sha256: 511d917e9bd6fddef53b6156beac1a6420917581ba4b799894ee228d1ad6d32a
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: 2. Hexagonal Architecture (Ports and Adapters)
---

# Boundary adapter

## Context

Keep transport details out of business decisions. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Map a database row into an Order value before calling pricing logic.
