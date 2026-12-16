---
id: testing-diagnostic-test-name
version: 1
name: Diagnostic test name
work_style: testing
subject: Failure readability
requirement: Name the scenario and expected outcome so a failing test identifies the broken behavior
  without reading its implementation.
purpose: Make test failure output a useful diagnostic entry point.
applicability:
  phases:
    - testing
  artifact_types:
    - test-code
    - test-plan
  excluded_artifact_types:
    - binary
  conditions: A behavior test is authored or renamed.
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

# Diagnostic test name

## Context

Make test failure output a useful diagnostic entry point. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Rejects an expired selection before dispatch describes both condition and result.
