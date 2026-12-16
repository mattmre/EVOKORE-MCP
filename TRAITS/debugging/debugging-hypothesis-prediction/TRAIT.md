---
id: debugging-hypothesis-prediction
version: 1
name: Hypothesis prediction
work_style: debugging
subject: Diagnostic hypothesis
requirement: Write the hypothesis and a discriminating observation that would support or reject it
  before the experiment.
purpose: Keep investigation conclusions tied to falsifiable predictions.
applicability:
  phases:
    - debugging
  artifact_types:
    - diagnostic-report
    - source-code
    - runtime-trace
  excluded_artifact_types:
    - binary
  conditions: Several plausible causes explain the current symptom.
  exceptions: []
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/WSHOBSON PLUGINS/developer-essentials/debugging-strategies/SKILL.md
      sha256: bd051dcd3fed5c42689e31b4fef662ae2a2f30139ff297759325db9539a94576
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: 1. The Scientific Method
---

# Hypothesis prediction

## Context

Keep investigation conclusions tied to falsifiable predictions. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

If the parser branch causes the failure, bypassing only that branch should remove it.
