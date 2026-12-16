---
id: debugging-reproduction-conditions
version: 1
name: Reproduction conditions
work_style: debugging
subject: Failure reproducibility
requirement: Record the exact action, inputs, environment and observed failure frequency for the
  reproduction being investigated.
purpose: Give experiments a stable starting point.
applicability:
  phases:
    - debugging
  artifact_types:
    - diagnostic-report
    - source-code
    - runtime-trace
  excluded_artifact_types:
    - binary
  conditions: An investigation has a reported failure or intermittent symptom.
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
      section: "Phase 1: Reproduce"
---

# Reproduction conditions

## Context

Give experiments a stable starting point. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Note that a large import fails on the second attempt in one runtime version.
