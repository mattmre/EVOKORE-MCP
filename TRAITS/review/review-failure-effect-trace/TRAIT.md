---
id: review-failure-effect-trace
version: 1
name: Failure effect trace
work_style: review
subject: Failure-path review
requirement: Trace a relevant dependency failure through cleanup, caller response and retained state
  before claiming resilience.
purpose: Review the full observable effect of a failure path.
applicability:
  phases:
    - review
  artifact_types:
    - source-code
    - configuration
    - change-set
  excluded_artifact_types:
    - binary
  conditions: Changed code performs I/O or depends on another component.
  exceptions: []
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/ORCHESTRATION FRAMEWORK/panel-of-experts/panels/code-refinement.md
      sha256: 11425e41eb3d51920a21444e0a3bb53c26f2ae6cd8d911cd670d05eb5fab82ba
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: "Step 3: SOLO — Independent Expert Reviews"
---

# Failure effect trace

## Context

Review the full observable effect of a failure path. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Follow a failed file write through the temporary file cleanup and returned result.
