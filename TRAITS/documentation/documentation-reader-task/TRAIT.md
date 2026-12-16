---
id: documentation-reader-task
version: 1
name: Reader task
work_style: documentation
subject: Documentation purpose
requirement: Open a guide with the reader's concrete task and expected result before introducing
  implementation detail.
purpose: Make the documentation's value and intended audience apparent.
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
  conditions: A task-oriented guide or overview is being authored.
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

# Reader task

## Context

Make the documentation's value and intended audience apparent. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Begin with connecting a client and seeing its first tool list.
