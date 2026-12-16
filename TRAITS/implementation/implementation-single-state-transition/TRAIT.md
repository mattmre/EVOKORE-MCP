---
id: implementation-single-state-transition
version: 1
name: Single state transition
work_style: implementation
subject: Mutation cohesion
requirement: Keep one logical state transition in one named operation and make its preconditions and
  resulting state visible together.
purpose: Allow state changes to be understood as a unit.
applicability:
  phases:
    - implementation
  artifact_types:
    - source-code
    - configuration
  excluded_artifact_types:
    - generated-code
    - binary
  conditions: The change mutates related fields that form one logical transition.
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

# Single state transition

## Context

Allow state changes to be understood as a unit. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

A cancel operation updates cancellation state and reason together.
