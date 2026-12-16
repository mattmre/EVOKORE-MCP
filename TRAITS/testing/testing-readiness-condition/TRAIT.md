---
id: testing-readiness-condition
version: 1
name: Readiness condition
work_style: testing
subject: Asynchronous test synchronization
requirement: Wait for the specific observable state or response needed by the next assertion with a
  bounded timeout.
purpose: Avoid timing guesses that cause nondeterministic tests.
applicability:
  phases:
    - testing
  artifact_types:
    - test-code
    - test-plan
  excluded_artifact_types:
    - binary
  conditions: The test waits for asynchronous UI, network or worker progress.
  exceptions: []
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/WSHOBSON PLUGINS/developer-essentials/e2e-testing-patterns/SKILL.md
      sha256: cd6839b67c42147a846e4665b3e92204ba54b9e2d385d24bfea028093a5f12e1
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: "Pattern 3: Waiting Strategies"
---

# Readiness condition

## Context

Avoid timing guesses that cause nondeterministic tests. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Await the enabled submit button instead of sleeping for three seconds.
