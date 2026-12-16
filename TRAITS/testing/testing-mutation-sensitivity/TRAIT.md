---
id: testing-mutation-sensitivity
version: 1
name: Mutation sensitivity
work_style: testing
subject: Assertion strength
requirement: Explain one plausible wrong behavior that the test would reject and strengthen the
  oracle if that wrong behavior would still pass.
purpose: Assess coverage through defect detection rather than execution count.
applicability:
  phases:
    - testing
  artifact_types:
    - test-code
    - test-plan
  excluded_artifact_types:
    - binary
  conditions: A test validates a critical branch or business invariant.
  exceptions:
    - A reasoned counterexample does not claim that mutation tooling was run.
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: persona-derived
  references:
    - path: SKILLS/ORCHESTRATION FRAMEWORK/panel-of-experts/expert-roster.md
      sha256: 39515cd7209bde854d9974ed00450342557533838517a874d0b13f918d3834de
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: Dr. Patricia Okonkwo — QA Architect
---

# Mutation sensitivity

## Context

Assess coverage through defect detection rather than execution count. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Reversing the authorization comparison must fail the access test.
