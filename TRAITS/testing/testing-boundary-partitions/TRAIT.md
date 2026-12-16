---
id: testing-boundary-partitions
version: 1
name: Boundary partitions
work_style: testing
subject: Scenario selection
requirement: Choose inputs from distinct relevant boundary partitions and state the expected outcome
  for each selected partition.
purpose: Cover meaningful cases instead of repeating similar happy paths.
applicability:
  phases:
    - testing
  artifact_types:
    - test-code
    - test-plan
  excluded_artifact_types:
    - binary
  conditions: The behavior branches on size, range, emptiness or input validity.
  exceptions: []
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/ORCHESTRATION FRAMEWORK/panel-of-experts/panels/testing-quality.md
      sha256: a5ba9c1496a5804b292563bc564c802d865ed235e1c99fce763158c2af5f6eff
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: "Step 3: SOLO — Independent Expert Reviews"
---

# Boundary partitions

## Context

Cover meaningful cases instead of repeating similar happy paths. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

A length limit gets empty, limit and limit-plus-one scenarios.
