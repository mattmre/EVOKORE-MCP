---
id: efficiency-cache-freshness
version: 1
name: Cache freshness
work_style: efficiency
subject: Repeated metadata computation
requirement: Define the freshness key, invalidation rule and cache-miss behavior when caching
  repeated metadata or computed results.
purpose: Make saved work consistent with current source and configuration.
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
  conditions: A proposed optimization caches values that can become stale.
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
      section: 2. 3-Tier Cache (L1 in-memory, L2 filesystem, L3 remote registry)
---

# Cache freshness

## Context

Make saved work consistent with current source and configuration. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

A schema cache key includes the source content identity.
