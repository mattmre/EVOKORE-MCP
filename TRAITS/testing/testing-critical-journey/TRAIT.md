---
id: testing-critical-journey
version: 1
name: Critical journey
work_style: testing
subject: End-to-end scope
requirement: Use an end-to-end test for a critical user journey and put isolated logic cases at a
  narrower level when the same outcome is covered there.
purpose: Keep expensive journey tests focused on integration value.
applicability:
  phases:
    - testing
  artifact_types:
    - test-code
    - test-plan
  excluded_artifact_types:
    - binary
  conditions: A test plan allocates scenarios across unit, integration and end-to-end levels.
  exceptions:
    - Required integration and release suites retain their required scope.
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/WSHOBSON PLUGINS/developer-essentials/e2e-testing-patterns/SKILL.md
      sha256: cd6839b67c42147a846e4665b3e92204ba54b9e2d385d24bfea028093a5f12e1
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: 1. E2E Testing Fundamentals
---

# Critical journey

## Context

Keep expensive journey tests focused on integration value. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Checkout has one complete journey while price boundary cases remain unit tests.
