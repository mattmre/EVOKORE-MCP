---
id: efficiency-independent-batch
version: 1
name: Independent batch
work_style: efficiency
subject: Transport overhead
requirement: Batch or pipeline operations only after establishing that they have no ordering
  dependency and the receiving protocol supports the chosen form.
purpose: Reduce round trips without changing operation semantics.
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
  conditions: Several compatible independent operations target the same transport.
  exceptions:
    - Mutations, approvals and dependent calls retain their required sequence and permission checks.
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/EVOKORE EXTENSIONS/v3-mcp-optimization/SKILL.md
      sha256: b37d953a9e2465ff52ceb642021334c436f11da600ba5c08a41ca91c730515ff
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: 3. Batch Request Compression
---

# Independent batch

## Context

Reduce round trips without changing operation semantics. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Batch read-only metadata lookups whose results do not feed each other.
