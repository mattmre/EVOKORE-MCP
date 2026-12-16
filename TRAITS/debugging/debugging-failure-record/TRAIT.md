---
id: debugging-failure-record
version: 1
name: Failure record
work_style: debugging
subject: Error evidence capture
requirement: Preserve the relevant full error code, stack or message and its event context before
  summarizing the failure.
purpose: Keep the diagnostic signal available for later investigation.
applicability:
  phases:
    - debugging
  artifact_types:
    - diagnostic-report
    - source-code
    - runtime-trace
  excluded_artifact_types:
    - binary
  conditions: The runtime emits an error or crash diagnostic.
  exceptions:
    - Redact secrets and sensitive payloads according to existing data-handling rules.
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/WSHOBSON PLUGINS/developer-essentials/debugging-strategies/SKILL.md
      sha256: bd051dcd3fed5c42689e31b4fef662ae2a2f30139ff297759325db9539a94576
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: "Phase 2: Gather Information"
---

# Failure record

## Context

Keep the diagnostic signal available for later investigation. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Store the complete parser stack with input identity and runtime version.
