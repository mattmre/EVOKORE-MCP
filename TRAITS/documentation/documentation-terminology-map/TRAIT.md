---
id: documentation-terminology-map
version: 1
name: Terminology map
work_style: documentation
subject: Consistent wording
requirement: Use one documented term per concept and explicitly map aliases when existing interfaces
  use different words.
purpose: Reduce ambiguity across guides and reference pages.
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
  conditions: Several documents describe the same concepts with varying terminology.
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

# Terminology map

## Context

Reduce ambiguity across guides and reference pages. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Explain how workspace in the UI corresponds to project_id in the API.
