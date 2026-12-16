---
id: implementation-independent-validation-errors
version: 1
name: Independent validation errors
work_style: implementation
subject: Batch input feedback
requirement: Collect independent field validation errors in a structured result while stopping
  checks that depend on invalid earlier values.
purpose: Let callers correct independent input mistakes in one pass.
applicability:
  phases:
    - implementation
  artifact_types:
    - source-code
    - configuration
  excluded_artifact_types:
    - generated-code
    - binary
  conditions: Several unrelated fields can be validated without performing side effects.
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
      section: "Pattern 2: Error Aggregation"
---

# Independent validation errors

## Context

Let callers correct independent input mistakes in one pass. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Report invalid email and missing name together before attempting a write.
