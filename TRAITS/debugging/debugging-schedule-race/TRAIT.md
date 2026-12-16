---
id: debugging-schedule-race
version: 1
name: Schedule race
work_style: debugging
subject: Intermittent failure investigation
requirement: Record the relevant state transitions and operation ordering, then vary scheduling in a
  controlled reproduction of an intermittent failure.
purpose: Make timing-sensitive defects reproducible enough to diagnose.
applicability:
  phases:
    - debugging
  artifact_types:
    - diagnostic-report
    - source-code
    - runtime-trace
  excluded_artifact_types:
    - binary
  conditions: A symptom varies with timing or concurrent access.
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
      section: "Pattern 1: Intermittent Bugs"
---

# Schedule race

## Context

Make timing-sensitive defects reproducible enough to diagnose. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Delay one read to expose a stale-write interleaving and capture the transition order.
