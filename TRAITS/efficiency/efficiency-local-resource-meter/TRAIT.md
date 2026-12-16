---
id: efficiency-local-resource-meter
version: 1
name: Local resource meter
work_style: efficiency
subject: Self-hosted resource reporting
requirement: Use occupancy, memory and context metrics for a local model workload, and distinguish
  profile-derived pricing from actual spend.
purpose: Report the resource limiting local execution instead of invented monetary savings.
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
  conditions: An efficiency report describes a self-hosted model workload.
  exceptions:
    - Host and provider routing authority remain unchanged.
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/SELF-HOSTED OPS/zero-cost-metering/SKILL.md
      sha256: aa7064a555e6d51c5cb8c5a23eff212c3a4681c8568fae68a14ec2c68c5b6c83
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: EVOKORE analytics under a local profile
---

# Local resource meter

## Context

Report the resource limiting local execution instead of invented monetary savings. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Report GPU occupancy and context growth without converting them to a billed token charge.
