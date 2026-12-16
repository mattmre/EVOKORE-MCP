---
id: architecture-replacement-seam
version: 1
name: Replacement seam
work_style: architecture
subject: Component replacement
requirement: Identify the interface that would let one expected external component change without
  changing domain behavior.
purpose: Locate a practical seam rather than adding abstraction everywhere.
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
  conditions: An external technology or provider is expected to vary.
  exceptions:
    - Do not add a speculative extension mechanism without an expected substitution.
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

# Replacement seam

## Context

Locate a practical seam rather than adding abstraction everywhere. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

A payment port allows a provider adapter to change behind a stable domain result.
