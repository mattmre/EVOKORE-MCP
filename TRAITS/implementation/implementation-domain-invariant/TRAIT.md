---
id: implementation-domain-invariant
version: 1
name: Domain invariant
work_style: implementation
subject: Business validation
requirement: Place a business invariant beside the domain operation that can violate it and return a
  distinguishable rejection.
purpose: Make invalid domain transitions visible to callers.
applicability:
  phases:
    - implementation
  artifact_types:
    - source-code
    - configuration
  excluded_artifact_types:
    - generated-code
    - binary
  conditions: The implementation adds or changes a domain state transition.
  exceptions: []
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/WSHOBSON PLUGINS/backend-development/architecture-patterns/SKILL.md
      sha256: 511d917e9bd6fddef53b6156beac1a6420917581ba4b799894ee228d1ad6d32a
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: Implementation Example
---

# Domain invariant

## Context

Make invalid domain transitions visible to callers. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

A deactivated account rejects order creation through the domain operation.
