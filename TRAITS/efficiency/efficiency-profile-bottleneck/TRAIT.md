---
id: efficiency-profile-bottleneck
version: 1
name: Profile bottleneck
work_style: efficiency
subject: Optimization target
requirement: Identify the measured bottleneck and its relevant workload before selecting a performance change.
purpose: Spend optimization effort on the limiting path.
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
  conditions: A change is proposed primarily to improve runtime performance.
  exceptions: []
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/EVOKORE EXTENSIONS/v3-mcp-optimization/SKILL.md
      sha256: b37d953a9e2465ff52ceb642021334c436f11da600ba5c08a41ca91c730515ff
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: Trigger
---

# Profile bottleneck

## Context

Spend optimization effort on the limiting path. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

A startup profile shows child boot dominates dispatch lookup time.
