---
id: debugging-regression-interval
version: 1
name: Regression interval
work_style: debugging
subject: Change localization
requirement: Identify a known working source version and failing source version, then narrow the
  change interval with reproducible observations.
purpose: Locate the introduction of a regression from explicit endpoints.
applicability:
  phases:
    - debugging
  artifact_types:
    - diagnostic-report
    - source-code
    - runtime-trace
  excluded_artifact_types:
    - binary
  conditions: A failure is believed to have been introduced between source versions.
  exceptions:
    - Any checkout or history operation must preserve unrelated changes and follow existing Git
      permissions.
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/WSHOBSON PLUGINS/developer-essentials/debugging-strategies/SKILL.md
      sha256: bd051dcd3fed5c42689e31b4fef662ae2a2f30139ff297759325db9539a94576
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: "Technique 1: Binary Search Debugging"
---

# Regression interval

## Context

Locate the introduction of a regression from explicit endpoints. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Record the last working revision and first reproduced failing revision before narrowing.
