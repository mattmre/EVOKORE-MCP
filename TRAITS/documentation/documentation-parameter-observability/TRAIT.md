---
id: documentation-parameter-observability
version: 1
name: Parameter observability
work_style: documentation
subject: API parameter documentation
requirement: Describe each non-obvious parameter's accepted form, default and effect on the
  observable response or side effect.
purpose: Make a consumer able to use the contract without reading source.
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
  conditions: An API reference documents non-obvious or conditional parameters.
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

# Parameter observability

## Context

Make a consumer able to use the contract without reading source. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Explain that a zero limit rejects input rather than returning an empty page.
