---
id: debugging-retained-memory
version: 1
name: Retained memory
work_style: debugging
subject: Memory growth diagnosis
requirement: Compare retained allocations across a defined repeated operation and separate
  persistent retention from temporary allocation peaks.
purpose: Avoid calling every high-water mark a leak.
applicability:
  phases:
    - debugging
  artifact_types:
    - diagnostic-report
    - source-code
    - runtime-trace
  excluded_artifact_types:
    - binary
  conditions: The symptom is growing memory use across repeated work.
  exceptions:
    - Heap capture can contain sensitive data and follows existing capture permissions.
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/WSHOBSON PLUGINS/developer-essentials/debugging-strategies/SKILL.md
      sha256: bd051dcd3fed5c42689e31b4fef662ae2a2f30139ff297759325db9539a94576
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: "Technique 4: Memory Leak Detection"
---

# Retained memory

## Context

Avoid calling every high-water mark a leak. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Compare heap snapshots before and after repeated closed sessions.
