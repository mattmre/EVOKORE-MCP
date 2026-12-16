---
id: documentation-code-aligned-reference
version: 1
name: Code-aligned reference
work_style: documentation
subject: Reference accuracy
requirement: Tie documented names, paths and configuration keys to the current implementation and
  identify the version the reference describes.
purpose: Prevent stale names from becoming apparently current instructions.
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
  conditions: Documentation makes factual claims about implemented interfaces or files.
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

# Code-aligned reference

## Context

Prevent stale names from becoming apparently current instructions. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

The reference uses the exported option name and identifies the supported release.
