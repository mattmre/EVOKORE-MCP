---
id: architecture-failure-containment
version: 1
name: Failure containment
work_style: architecture
subject: Dependency failure design
requirement: Define the boundary at which a dependency failure is contained and the observable
  degraded or failed result beyond that boundary.
purpose: Make blast radius part of the component contract.
applicability:
  phases:
    - planning
    - design
  artifact_types:
    - design-document
    - source-code
    - api-contract
  excluded_artifact_types:
    - generated-code
    - binary
  conditions: A dependency failure could affect unrelated requests or components.
  exceptions: []
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/WSHOBSON PLUGINS/developer-essentials/error-handling-patterns/SKILL.md
      sha256: b3b8d5eb9ad76cd65f6ceb7efa19be83d213b1e97bd039f4180d634cf43a6b92
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: "Pattern 1: Circuit Breaker"
---

# Failure containment

## Context

Make blast radius part of the component contract. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

An open circuit returns a named unavailable result instead of exhausting every worker.
