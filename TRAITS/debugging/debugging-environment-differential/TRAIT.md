---
id: debugging-environment-differential
version: 1
name: Environment differential
work_style: debugging
subject: Working versus failing comparison
requirement: Compare a working and failing case using explicit environment, data and version
  differences before attributing the failure to one difference.
purpose: Expose candidate causes through a controlled comparison.
applicability:
  phases:
    - debugging
  artifact_types:
    - diagnostic-report
    - source-code
    - runtime-trace
  excluded_artifact_types:
    - binary
  conditions: The behavior succeeds in one environment or case and fails in another.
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
      section: "Technique 2: Differential Debugging"
---

# Environment differential

## Context

Expose candidate causes through a controlled comparison. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Compare dependency versions, record counts and permissions between the two runs.
