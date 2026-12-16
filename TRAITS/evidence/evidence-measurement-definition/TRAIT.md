---
id: evidence-measurement-definition
version: 1
name: Measurement definition
work_style: evidence
subject: Measurement semantics
requirement: Name the measured quantity, unit and collection method, and label estimates separately
  from observed measurements.
purpose: Prevent metrics with different meanings from being combined.
applicability:
  phases:
    - verification
    - review
  artifact_types:
    - evidence-record
    - assessment
    - verification-report
  excluded_artifact_types:
    - binary
  conditions: A report presents token, cost, latency, resource or context metrics.
  exceptions:
    - Profile-specific pricing or estimates are not provider billing or quota evidence.
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/SELF-HOSTED OPS/zero-cost-metering/SKILL.md
      sha256: aa7064a555e6d51c5cb8c5a23eff212c3a4681c8568fae68a14ec2c68c5b6c83
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: What to meter instead of USD
---

# Measurement definition

## Context

Prevent metrics with different meanings from being combined. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Report emitted UTF-8 bytes separately from a character-based token estimate.
