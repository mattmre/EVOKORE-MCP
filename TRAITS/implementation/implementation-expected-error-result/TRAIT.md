---
id: implementation-expected-error-result
version: 1
name: Expected error result
work_style: implementation
subject: Expected failure representation
requirement: Represent expected validation or missing-data failures with a documented result or
  typed error that callers can handle explicitly.
purpose: Avoid disguising expected failure as successful data.
applicability:
  phases:
    - implementation
  artifact_types:
    - source-code
    - configuration
  excluded_artifact_types:
    - generated-code
    - binary
  conditions: The operation has expected invalid-input or missing-record outcomes.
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
      section: 1. Error Handling Philosophies
---

# Expected error result

## Context

Avoid disguising expected failure as successful data. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Return a named not-found outcome rather than an empty success object.
