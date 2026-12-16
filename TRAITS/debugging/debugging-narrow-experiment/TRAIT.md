---
id: debugging-narrow-experiment
version: 1
name: Narrow experiment
work_style: debugging
subject: Variable isolation
requirement: Change one relevant variable or isolated component in an experiment and state what
  other conditions remain controlled.
purpose: Make the result interpretable without mixing independent changes.
applicability:
  phases:
    - debugging
  artifact_types:
    - diagnostic-report
    - source-code
    - runtime-trace
  excluded_artifact_types:
    - binary
  conditions: An experiment is intended to distinguish among candidate causes.
  exceptions:
    - Emergency mitigation follows its existing incident authority; this trait does not delay it.
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/WSHOBSON PLUGINS/developer-essentials/debugging-strategies/SKILL.md
      sha256: bd051dcd3fed5c42689e31b4fef662ae2a2f30139ff297759325db9539a94576
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: "Phase 4: Test & Verify"
---

# Narrow experiment

## Context

Make the result interpretable without mixing independent changes. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Use the same input with only the adapter stubbed out.
