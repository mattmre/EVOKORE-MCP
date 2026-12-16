---
id: debugging-minimal-reproducer
version: 1
name: Minimal reproducer
work_style: debugging
subject: Diagnostic reduction
requirement: Reduce a failing case while retaining the same observable failure, and record the
  smallest retained trigger found.
purpose: Separate essential conditions from incidental complexity.
applicability:
  phases:
    - debugging
  artifact_types:
    - diagnostic-report
    - source-code
    - runtime-trace
  excluded_artifact_types:
    - binary
  conditions: A failing case contains substantial unrelated code or data.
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

# Minimal reproducer

## Context

Separate essential conditions from incidental complexity. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Keep the two concurrent writes that reproduce the loss and remove unrelated requests.
