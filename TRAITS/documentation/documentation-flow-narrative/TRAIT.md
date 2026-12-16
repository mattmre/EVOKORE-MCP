---
id: documentation-flow-narrative
version: 1
name: Flow narrative
work_style: documentation
subject: System explanation
requirement: Explain how one representative input moves through named components to its output,
  including the state or data transformed at each step.
purpose: Make architecture descriptions follow an understandable operation.
applicability:
  phases:
    - documentation
  artifact_types:
    - documentation
    - api-reference
    - guide
  excluded_artifact_types:
    - generated-code
    - binary
  conditions: Documentation explains a multi-component workflow or service.
  exceptions: []
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/GENERAL CODING WORKFLOWS/docs-architect/SKILL.md
      sha256: a5c4840ffdc76d08badf4e0e121c3df6d781c9e1fc64f8323b5a5d10631649d8
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: 1. Documentation Overhaul Project
---

# Flow narrative

## Context

Make architecture descriptions follow an understandable operation. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

A tool request moves from routing to permission check to child dispatch to result.
