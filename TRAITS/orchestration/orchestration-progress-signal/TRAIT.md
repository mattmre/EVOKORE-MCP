---
id: orchestration-progress-signal
version: 1
name: Progress signal
work_style: orchestration
subject: Worker status
requirement: Report completed output, current blocker and next concrete action when a task's status
  materially changes.
purpose: Make coordination updates useful for routing the next action.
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
  conditions: A worker starts, completes or becomes blocked on meaningful work.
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
      section: Status Update Template
---

# Progress signal

## Context

Make coordination updates useful for routing the next action. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

The schema is authored; integration awaits the runtime owner's parser contract.
