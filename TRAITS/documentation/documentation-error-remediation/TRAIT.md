---
id: documentation-error-remediation
version: 1
name: Error remediation
work_style: documentation
subject: Failure documentation
requirement: Document a relevant error's meaning, triggering condition and the consumer action that
  can resolve or handle it.
purpose: Turn error reference text into usable recovery guidance.
applicability:
  phases:
    - documentation
  artifact_types:
    - documentation
    - api-reference
    - guide
  excluded_artifact_types:
    - generated-code
    - binary
  conditions: An interface exposes stable errors that a consumer may encounter.
  exceptions: []
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/ORCHESTRATION FRAMEWORK/panel-of-experts/panels/documentation-quality.md
      sha256: 9f2a3548261c217fc9d7b162ec907b4246185533dd248a2012738ded065a8530
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: "Step 3: SOLO — Independent Expert Reviews"
---

# Error remediation

## Context

Turn error reference text into usable recovery guidance. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

An expired-selection error explains how to select again against the current source.
