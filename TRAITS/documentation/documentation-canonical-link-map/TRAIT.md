---
id: documentation-canonical-link-map
version: 1
name: Canonical link map
work_style: documentation
subject: Documentation navigation
requirement: Point readers to a canonical document for a topic and record renamed or superseded
  paths when reorganizing links.
purpose: Keep document reorganization navigable and traceable.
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
  conditions: Documentation moves, merges or supersedes an existing topic.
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
      section: 2. Documentation Wiring (Following Overhaul)
---

# Canonical link map

## Context

Keep document reorganization navigable and traceable. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

A docs index maps an older setup filename to the current setup guide.
