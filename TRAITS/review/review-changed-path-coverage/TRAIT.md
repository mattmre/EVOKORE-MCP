---
id: review-changed-path-coverage
version: 1
name: Changed path coverage
work_style: review
subject: Review breadth
requirement: Map changed entry points to their direct effects and identify which branches the
  reviewed tests actually cover.
purpose: Expose behavior omitted from a review based only on a passing summary.
applicability:
  phases:
    - review
  artifact_types:
    - source-code
    - configuration
    - change-set
  excluded_artifact_types:
    - binary
  conditions: A change introduces branches or new entry points.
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
      section: "Phase 3: Line-by-Line Review (10-20 minutes)"
---

# Changed path coverage

## Context

Expose behavior omitted from a review based only on a passing summary. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

A tool gains a new operation; existing status tests do not cover its write branch.
