---
id: efficiency-comparable-baseline
version: 1
name: Comparable baseline
work_style: efficiency
subject: Performance comparison
requirement: Compare before and after measurements using the same workload, environment and measured
  quantity, and record material differences.
purpose: Make reported gains interpretable.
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
  conditions: A report attributes a performance change to an implementation.
  exceptions: []
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/WSHOBSON PLUGINS/python-development/python-performance-optimization/SKILL.md
      sha256: 84c9d00a347461c9da84a9cf2478f13dc990f2487bfdfcc811786de9e3353418
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: 2. Performance Metrics
---

# Comparable baseline

## Context

Make reported gains interpretable. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Use the same dataset and runtime when comparing end-to-end latency.
