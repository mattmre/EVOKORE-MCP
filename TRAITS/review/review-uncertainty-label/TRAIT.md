---
id: review-uncertainty-label
version: 1
name: Uncertainty label
work_style: review
subject: Review epistemics
requirement: Distinguish observed behavior, source-based inference and unresolved questions in review feedback.
purpose: Prevent a question or suspicion from being reported as a verified finding.
applicability:
  phases:
    - review
  artifact_types:
    - source-code
    - configuration
    - change-set
  excluded_artifact_types:
    - binary
  conditions: The review lacks direct runtime evidence for a potential issue.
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
      section: "Technique 2: The Question Approach"
---

# Uncertainty label

## Context

Prevent a question or suspicion from being reported as a verified finding. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Describe a suspected timeout path as source-based reasoning and identify the missing observation.
