---
id: efficiency-lazy-parse-boundary
version: 1
name: Lazy parse boundary
work_style: efficiency
subject: Deferred deserialization
requirement: Defer parsing a large optional payload only when the first-use path and required
  validation remain explicit.
purpose: Avoid paying parse cost for unused data without hiding validation failures.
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
  conditions: Profiling shows parsing unused schemas or metadata is material.
  exceptions:
    - Do not defer validation that the existing registration contract requires.
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/EVOKORE EXTENSIONS/v3-mcp-optimization/SKILL.md
      sha256: b37d953a9e2465ff52ceb642021334c436f11da600ba5c08a41ca91c730515ff
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: 5. Lazy Deserialization of Tool Schemas
---

# Lazy parse boundary

## Context

Avoid paying parse cost for unused data without hiding validation failures. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Keep the raw optional schema and memoize its parse on authorized inspection.
