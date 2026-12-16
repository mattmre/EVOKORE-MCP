---
id: handoff-artifact-custody
version: 1
name: Artifact custody
work_style: handoff
subject: Output locations
requirement: List durable paths or references for important outputs and distinguish temporary
  diagnostics from deliverables.
purpose: Keep the successor from depending on an unlocated artifact.
applicability:
  phases:
    - handoff
  artifact_types:
    - handoff
    - checkpoint
    - session-report
  excluded_artifact_types:
    - binary
  conditions: Work produced reports, logs, captures or generated outputs.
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
      section: Files Touched
---

# Artifact custody

## Context

Keep the successor from depending on an unlocated artifact. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Link the durable verification log and label the scratch trace as temporary.
