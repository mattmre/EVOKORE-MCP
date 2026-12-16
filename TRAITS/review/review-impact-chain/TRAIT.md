---
id: review-impact-chain
version: 1
name: Impact chain
work_style: review
subject: Finding causality
requirement: For each reported defect, connect the changed behavior to a concrete trigger and user
  or system consequence.
purpose: Make review findings assessable from cause to impact.
applicability:
  phases:
    - review
  artifact_types:
    - source-code
    - configuration
    - change-set
  excluded_artifact_types:
    - binary
  conditions: A reviewer proposes a defect finding about changed behavior.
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
      section: 2. Effective Feedback
---

# Impact chain

## Context

Make review findings assessable from cause to impact. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

An unset timeout can hold a worker slot when the peer stops responding.
