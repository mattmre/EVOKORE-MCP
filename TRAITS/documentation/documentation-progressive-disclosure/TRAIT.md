---
id: documentation-progressive-disclosure
version: 1
name: Progressive disclosure
work_style: documentation
subject: Information order
requirement: Present basic usage before advanced variations and link complete reference details from
  the first place they become relevant.
purpose: Keep a useful path for new readers while retaining full detail.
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
  conditions: A document contains both introductory and advanced material.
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

# Progressive disclosure

## Context

Keep a useful path for new readers while retaining full detail. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Show a minimal connection before transport tuning and authentication variants.
