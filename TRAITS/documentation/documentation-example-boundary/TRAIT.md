---
id: documentation-example-boundary
version: 1
name: Example boundary
work_style: documentation
subject: Example fidelity
requirement: Label placeholders, required inputs and environment assumptions in an example, and
  state the outcome it is intended to demonstrate.
purpose: Prevent a short example from implying unverified or universal behavior.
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
  conditions: A document provides a runnable-looking example or sample output.
  exceptions:
    - Example inclusion is not evidence that the example was executed.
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

# Example boundary

## Context

Prevent a short example from implying unverified or universal behavior. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Mark a sample token as a placeholder and identify the local-only expected response.
