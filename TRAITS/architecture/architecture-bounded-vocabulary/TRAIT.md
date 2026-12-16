---
id: architecture-bounded-vocabulary
version: 1
name: Bounded vocabulary
work_style: architecture
subject: Domain terminology
requirement: Define ambiguous domain terms within their bounded context and record how values
  translate across contexts.
purpose: Avoid assuming identical words have identical domain meanings.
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
  conditions: Two modules or teams use overlapping domain terms.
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

# Bounded vocabulary

## Context

Avoid assuming identical words have identical domain meanings. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

An account in billing maps explicitly to a workspace owner in access management.
