---
id: implementation-collection-bound
version: 1
name: Collection bound
work_style: implementation
subject: Collection API shape
requirement: Expose an explicit page or limit for a collection that can grow without a fixed small
  bound, including how callers request subsequent results.
purpose: Make growth behavior clear in the API contract.
applicability:
  phases:
    - implementation
  artifact_types:
    - source-code
    - configuration
  excluded_artifact_types:
    - generated-code
    - binary
  conditions: A collection API can return data that grows with users or history.
  exceptions:
    - A contractually fixed small collection may remain unpaginated; state the bound.
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/WSHOBSON PLUGINS/backend-development/api-design-principles/SKILL.md
      sha256: bd5427121552ef148772778c4ac3aa46eab83443e35c513fe1ba7df9560c0656
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: "Pattern 2: Pagination and Filtering"
---

# Collection bound

## Context

Make growth behavior clear in the API contract. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

A list response carries items and a continuation cursor.
