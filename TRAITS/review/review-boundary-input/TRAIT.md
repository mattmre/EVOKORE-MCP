---
id: review-boundary-input
version: 1
name: Boundary input
work_style: review
subject: Input review
requirement: Examine one relevant empty, malformed or maximum-bound input at the changed boundary
  and explain the resulting behavior.
purpose: Focus edge-case reasoning on an actual boundary.
applicability:
  phases:
    - review
  artifact_types:
    - source-code
    - configuration
    - change-set
  excluded_artifact_types:
    - binary
  conditions: Changed code parses, indexes, counts or slices input.
  exceptions: []
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/WSHOBSON PLUGINS/developer-essentials/code-review-excellence/SKILL.md
      sha256: 8f7aa1ed39f6f48e14bc8541cbf0bf1760050812e305f47f4b27417ac587d9ae
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: 3. Review Scope
---

# Boundary input

## Context

Focus edge-case reasoning on an actual boundary. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Check how a zero-length collection reaches the pagination calculation.
