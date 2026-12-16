---
id: architecture-dependency-direction
version: 1
name: Dependency direction
work_style: architecture
subject: Architectural dependencies
requirement: Describe the permitted dependency direction between domain logic, adapters and
  infrastructure, including any intentional crossing.
purpose: Make layering decisions reviewable before implementation.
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
  conditions: A design introduces or reorganizes dependencies across architectural layers.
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
      section: 1. Clean Architecture (Uncle Bob)
---

# Dependency direction

## Context

Make layering decisions reviewable before implementation. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

A domain service depends on a repository port rather than a database client.
