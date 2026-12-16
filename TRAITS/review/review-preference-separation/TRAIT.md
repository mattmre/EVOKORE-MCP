---
id: review-preference-separation
version: 1
name: Preference separation
work_style: review
subject: Review signal
requirement: Label maintainability preferences as suggestions and reserve defect claims for behavior
  or an established requirement.
purpose: Keep personal style from obscuring correctness issues.
applicability:
  phases:
    - review
  artifact_types:
    - source-code
    - configuration
    - change-set
  excluded_artifact_types:
    - binary
  conditions: Review feedback includes a refactor or style preference.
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
      section: 1. The Review Mindset
---

# Preference separation

## Context

Keep personal style from obscuring correctness issues. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

An alternative helper shape is a suggestion unless the current shape violates a requirement.
