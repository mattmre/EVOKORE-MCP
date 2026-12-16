---
id: testing-mock-contract-fidelity
version: 1
name: Mock contract fidelity
work_style: testing
subject: Dependency substitution
requirement: Match a mock to the dependency contract, including a relevant failure shape, and label
  which integration behavior the mock cannot prove.
purpose: Avoid deriving integration confidence from an unrealistic substitute.
applicability:
  phases:
    - testing
  artifact_types:
    - test-code
    - test-plan
  excluded_artifact_types:
    - binary
  conditions: A test replaces a transport, service, clock or data adapter.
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

# Mock contract fidelity

## Context

Avoid deriving integration confidence from an unrealistic substitute. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

A mocked API rejects with the real error envelope and makes no live-provider claim.
