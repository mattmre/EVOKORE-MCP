---
id: orchestration-resolution-backlog
version: 1
name: Resolution backlog
work_style: orchestration
subject: Review follow-through
requirement: Turn accepted unresolved findings into owned work items with acceptance criteria and
  evidence expectations, preserving deferred or rejected decisions with reasons.
purpose: Connect review output to trackable remediation.
applicability:
  phases:
    - planning
    - orchestration
  artifact_types:
    - work-item
    - dispatch-plan
    - workflow
  excluded_artifact_types:
    - binary
  conditions: A review produces findings that need action or explicit disposition.
  exceptions: []
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/ORCHESTRATION FRAMEWORK/handoff-protocol/TASKS.md
      sha256: abed5f2af03bdb0261445171a32f567cfe2365e00122c1ca357029df673afe95
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: Review-to-Backlog Checklist
---

# Resolution backlog

## Context

Connect review output to trackable remediation. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

An accepted timeout finding becomes a scoped fix with a failure-path verification case.
