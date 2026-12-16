---
id: implementation-operation-semantics
version: 1
name: Operation semantics
work_style: implementation
subject: API operation intent
requirement: Choose operation names and read/write behavior that match the existing protocol
  contract, and describe any intentional deviation.
purpose: Make callers able to predict observable effects.
applicability:
  phases:
    - implementation
  artifact_types:
    - source-code
    - configuration
  excluded_artifact_types:
    - generated-code
    - binary
  conditions: The change adds or modifies an API operation.
  exceptions:
    - Preserve an established incompatible API until a separately scoped migration is authorized.
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/WSHOBSON PLUGINS/backend-development/api-design-principles/SKILL.md
      sha256: bd5427121552ef148772778c4ac3aa46eab83443e35c513fe1ba7df9560c0656
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: 1. RESTful Design Principles
---

# Operation semantics

## Context

Make callers able to predict observable effects. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

A read endpoint retrieves a resource without a hidden persistent update.
