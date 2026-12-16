---
id: handoff-verification-boundary
version: 1
name: Verification boundary
work_style: handoff
subject: Handoff validation claims
requirement: Describe which source and environment each verification result covers and name the
  verification that remains unperformed.
purpose: Keep a source checkpoint from implying runtime acceptance.
applicability:
  phases:
    - handoff
  artifact_types:
    - handoff
    - checkpoint
    - session-report
  excluded_artifact_types:
    - binary
  conditions: A handoff includes validation results or deferred validation.
  exceptions: []
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/ORCHESTRATION FRAMEWORK/handoff-protocol/SESSION_WRAP.md
      sha256: 6fe4c61dea2af9eb6c537d43ea4f41c6ee00979219cc7905f709127ae8dfa56e
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: Verification Evidence Example
---

# Verification boundary

## Context

Keep a source checkpoint from implying runtime acceptance. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

The local parser case passed on one revision; packaged consumer verification remains pending.
