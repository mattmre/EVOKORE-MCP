---
id: handoff-source-anchor
version: 1
name: Source anchor
work_style: handoff
subject: Resume identity
requirement: Identify the exact checkout, source revision and relevant uncommitted changes that the
  handoff describes.
purpose: Let a successor locate the same source state before continuing.
applicability:
  phases:
    - handoff
  artifact_types:
    - handoff
    - checkpoint
    - session-report
  excluded_artifact_types:
    - binary
  conditions: Work is handed to another session or owner.
  exceptions: []
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/ORCHESTRATION FRAMEWORK/commands/session-checkpoint/SKILL.md
      sha256: 8dca9a72501359500151e83ee2557c72aef0237b99f92e71cf28eab435f25601
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: Output
---

# Source anchor

## Context

Let a successor locate the same source state before continuing. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

A checkpoint names the isolated path, branch and changed files at the stop.
