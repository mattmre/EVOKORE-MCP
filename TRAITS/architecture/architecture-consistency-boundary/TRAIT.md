---
id: architecture-consistency-boundary
version: 1
name: Consistency boundary
work_style: architecture
subject: State consistency
requirement: State which values change atomically and where consistency may be delayed, including
  how callers observe the delay.
purpose: Make data integrity assumptions explicit in the design.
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
  conditions: A design spreads a logical operation across stored values or components.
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
      section: 3. Domain-Driven Design (DDD)
---

# Consistency boundary

## Context

Make data integrity assumptions explicit in the design. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Order acceptance is atomic locally while shipment status arrives asynchronously.
