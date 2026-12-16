---
id: testing-negative-network-path
version: 1
name: Negative network path
work_style: testing
subject: Transport failure coverage
requirement: For a changed network-dependent user flow, include a controlled failure response and
  assert the user-visible or API-visible failure behavior.
purpose: Exercise a relevant non-success path without depending on a live outage.
applicability:
  phases:
    - testing
  artifact_types:
    - test-code
    - test-plan
  excluded_artifact_types:
    - binary
  conditions: A test covers a flow with network failure handling.
  exceptions:
    - The controlled response does not demonstrate real provider availability or acceptance.
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/WSHOBSON PLUGINS/developer-essentials/e2e-testing-patterns/SKILL.md
      sha256: cd6839b67c42147a846e4665b3e92204ba54b9e2d385d24bfea028093a5f12e1
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: "Pattern 4: Network Mocking and Interception"
---

# Negative network path

## Context

Exercise a relevant non-success path without depending on a live outage. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Intercept a server error and assert the visible retryable error state.
