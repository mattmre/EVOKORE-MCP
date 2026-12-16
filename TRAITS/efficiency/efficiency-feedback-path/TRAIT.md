---
id: efficiency-feedback-path
version: 1
name: Feedback path
work_style: efficiency
subject: Test pipeline efficiency
requirement: Identify the longest measured feedback step and optimize its setup or scheduling while
  retaining the behavioral coverage it supplies.
purpose: Shorten feedback using observed pipeline work.
applicability:
  phases:
    - planning
    - implementation
    - optimization
  artifact_types:
    - source-code
    - workflow
    - performance-report
  excluded_artifact_types:
    - generated-code
    - binary
  conditions: A test or verification pipeline is being optimized.
  exceptions:
    - Required slow checks are not removed or treated as passed to improve reported speed.
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: persona-derived
  references:
    - path: SKILLS/ORCHESTRATION FRAMEWORK/panel-of-experts/expert-roster.md
      sha256: 39515cd7209bde854d9974ed00450342557533838517a874d0b13f918d3834de
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: Jun Watanabe — Test Automation Lead
---

# Feedback path

## Context

Shorten feedback using observed pipeline work. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Reuse an immutable fixture setup while keeping each test's mutable state isolated.
