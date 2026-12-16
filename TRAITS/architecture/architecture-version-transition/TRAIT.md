---
id: architecture-version-transition
version: 1
name: Version transition
work_style: architecture
subject: API evolution design
requirement: Describe how old and new consumers distinguish contract versions and how the transition ends.
purpose: Avoid ambiguous coexistence of incompatible contracts.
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
  conditions: A design changes a public contract incompatibly.
  exceptions: []
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/WSHOBSON PLUGINS/backend-development/api-design-principles/SKILL.md
      sha256: bd5427121552ef148772778c4ac3aa46eab83443e35c513fe1ba7df9560c0656
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: 3. API Versioning Strategies
---

# Version transition

## Context

Avoid ambiguous coexistence of incompatible contracts. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Keep the old response on v1 while v2 carries the new shape and retirement criteria.
