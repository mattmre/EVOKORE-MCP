---
id: testing-observable-oracle
version: 1
name: Observable oracle
work_style: testing
subject: Test assertions
requirement: Assert the externally meaningful outcome or state change that distinguishes correct
  behavior from merely executing a path.
purpose: Give each test an oracle capable of detecting a behavioral defect.
applicability:
  phases:
    - testing
  artifact_types:
    - test-code
    - test-plan
  excluded_artifact_types:
    - binary
  conditions: A test is added or revised for a behavior change.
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

# Observable oracle

## Context

Give each test an oracle capable of detecting a behavioral defect. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Assert the returned authorization error and absence of a write, rather than only no exception.
