---
id: efficiency-lookup-index
version: 1
name: Lookup index
work_style: efficiency
subject: Repeated keyed lookup
requirement: Consider a maintained index when profiling shows repeated linear keyed lookup is
  material, including registration and invalidation cost.
purpose: Trade scan work for an explicit index where it pays off.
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
  conditions: A hot path repeatedly finds objects by a stable key.
  exceptions:
    - Do not claim the source's example speedups as measurements of this workload.
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/EVOKORE EXTENSIONS/v3-mcp-optimization/SKILL.md
      sha256: b37d953a9e2465ff52ceb642021334c436f11da600ba5c08a41ca91c730515ff
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: 1. O(1) Hash-Map Tool Lookup
---

# Lookup index

## Context

Trade scan work for an explicit index where it pays off. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Build the tool-name map at registration and remove entries when tools disappear.
