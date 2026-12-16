---
id: review-severity-rationale
version: 1
name: Severity rationale
work_style: review
subject: Finding priority
requirement: Explain finding priority using likelihood, affected scope and consequence, separating
  preferences from demonstrated defects.
purpose: Help authors allocate attention proportionate to evidence.
applicability:
  phases:
    - review
  artifact_types:
    - source-code
    - configuration
    - change-set
  excluded_artifact_types:
    - binary
  conditions: A review assigns severity or calls a change blocking.
  exceptions:
    - Existing mandatory release or review gates retain their own blocking status.
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/WSHOBSON PLUGINS/developer-essentials/code-review-excellence/SKILL.md
      sha256: 8f7aa1ed39f6f48e14bc8541cbf0bf1760050812e305f47f4b27417ac587d9ae
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: "Technique 4: Differentiate Severity"
---

# Severity rationale

## Context

Help authors allocate attention proportionate to evidence. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

A common authenticated input crash outranks a naming preference.
