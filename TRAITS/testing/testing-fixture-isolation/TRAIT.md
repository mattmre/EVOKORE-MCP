---
id: testing-fixture-isolation
version: 1
name: Fixture isolation
work_style: testing
subject: Test data ownership
requirement: Give a test owned data and a lifecycle that prevents another test from changing its
  prerequisites or results.
purpose: Make test outcomes independent of execution order.
applicability:
  phases:
    - testing
  artifact_types:
    - test-code
    - test-plan
  excluded_artifact_types:
    - binary
  conditions: Tests create or mutate shared-looking data, files or service state.
  exceptions:
    - Cleanup is limited to the owned test fixture and remains subject to existing permissions.
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/WSHOBSON PLUGINS/developer-essentials/e2e-testing-patterns/SKILL.md
      sha256: cd6839b67c42147a846e4665b3e92204ba54b9e2d385d24bfea028093a5f12e1
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: "Pattern 2: Fixtures for Test Data"
---

# Fixture isolation

## Context

Make test outcomes independent of execution order. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Each test gets a unique workspace fixture and releases only that fixture.
