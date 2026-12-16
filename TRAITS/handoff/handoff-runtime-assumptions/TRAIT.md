---
id: handoff-runtime-assumptions
version: 1
name: Runtime assumptions
work_style: handoff
subject: Resume environment
requirement: Record the runtime and configuration assumptions required by the next action without
  embedding secret values.
purpose: Expose environment dependencies before resumption.
applicability:
  phases:
    - handoff
  artifact_types:
    - handoff
    - checkpoint
    - session-report
  excluded_artifact_types:
    - binary
  conditions: The next action depends on a local runtime or nondefault configuration.
  exceptions:
    - Secrets remain in approved secret storage and are referenced by name only.
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/ORCHESTRATION FRAMEWORK/handoff-protocol/STATUS.md
      sha256: f82e79035eeb41cd7aa64de2060c450c0135d99828dbb46f76673aebcc3fef66
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: Runtime Assumptions Checklist
---

# Runtime assumptions

## Context

Expose environment dependencies before resumption. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Name the runtime version and environment-variable names used by the check.
