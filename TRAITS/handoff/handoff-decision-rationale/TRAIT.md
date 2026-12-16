---
id: handoff-decision-rationale
version: 1
name: Decision rationale
work_style: handoff
subject: Handoff decisions
requirement: Carry forward consequential decisions with their reason and the source or discussion
  that established them.
purpose: Avoid reopening resolved choices without context.
applicability:
  phases:
    - handoff
  artifact_types:
    - handoff
    - checkpoint
    - session-report
  excluded_artifact_types:
    - binary
  conditions: The session made a decision that constrains remaining work.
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
      section: Decisions
---

# Decision rationale

## Context

Avoid reopening resolved choices without context. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Record why the parser rejects unknown fields and link its contract.
