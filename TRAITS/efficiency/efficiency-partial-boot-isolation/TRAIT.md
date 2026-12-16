---
id: efficiency-partial-boot-isolation
version: 1
name: Partial boot isolation
work_style: efficiency
subject: Independent startup work
requirement: Overlap independent startup operations while retaining each outcome and allowing the
  documented healthy subset to proceed.
purpose: Reduce serialized startup delay without concealing a failed component.
applicability:
  phases:
    - planning
    - implementation
    - optimization
  artifact_types:
    - source-code
    - workflow
    - performance-report
  excluded_artifact_types:
    - generated-code
    - binary
  conditions: Startup work contains independent components with supported partial availability.
  exceptions:
    - Required startup dependencies and readiness checks retain their existing ordering.
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/EVOKORE EXTENSIONS/v3-mcp-optimization/SKILL.md
      sha256: b37d953a9e2465ff52ceb642021334c436f11da600ba5c08a41ca91c730515ff
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: 6. Parallel Child Server Boot with `Promise.allSettled`
---

# Partial boot isolation

## Context

Reduce serialized startup delay without concealing a failed component. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Collect settled boot results and report the failed child beside healthy children.
