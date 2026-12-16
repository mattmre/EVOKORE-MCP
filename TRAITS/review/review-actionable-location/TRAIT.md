---
id: review-actionable-location
version: 1
name: Actionable location
work_style: review
subject: Finding repair scope
requirement: Anchor a finding to the smallest relevant location and describe the behavior a
  correction should establish.
purpose: Give the author a concrete place and outcome for a fix.
applicability:
  phases:
    - review
  artifact_types:
    - source-code
    - configuration
    - change-set
  excluded_artifact_types:
    - binary
  conditions: The review identifies a change that needs correction.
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

# Actionable location

## Context

Give the author a concrete place and outcome for a fix. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Point to the parser branch that accepts an invalid type and state the rejection expected.
