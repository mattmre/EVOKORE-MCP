---
id: implementation-degraded-result-label
version: 1
name: Degraded result label
work_style: implementation
subject: Fallback semantics
requirement: Label fallback output with its reduced freshness or capability and preserve the primary
  failure for diagnosis.
purpose: Make graceful degradation explicit to consumers.
applicability:
  phases:
    - implementation
  artifact_types:
    - source-code
    - configuration
  excluded_artifact_types:
    - generated-code
    - binary
  conditions: An implementation substitutes cached, default or reduced functionality after a failure.
  exceptions:
    - Do not introduce fallback where the existing contract requires a hard failure.
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/WSHOBSON PLUGINS/developer-essentials/error-handling-patterns/SKILL.md
      sha256: b3b8d5eb9ad76cd65f6ceb7efa19be83d213b1e97bd039f4180d634cf43a6b92
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: "Pattern 3: Graceful Degradation"
---

# Degraded result label

## Context

Make graceful degradation explicit to consumers. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

A cached exchange quote includes its timestamp and the unavailable live source.
