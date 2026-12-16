---
id: implementation-explicit-domain-names
version: 1
name: Explicit domain names
work_style: implementation
subject: Naming clarity
requirement: Name values and operations for the domain concept and observable action rather than
  their incidental storage representation.
purpose: Reduce the amount of author context needed to read code.
applicability:
  phases:
    - implementation
  artifact_types:
    - source-code
    - configuration
  excluded_artifact_types:
    - generated-code
    - binary
  conditions: New or substantially changed names represent domain concepts.
  exceptions: []
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: persona-derived
  references:
    - path: SKILLS/ORCHESTRATION FRAMEWORK/panel-of-experts/expert-roster.md
      sha256: 39515cd7209bde854d9974ed00450342557533838517a874d0b13f918d3834de
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: Margaret Chen — Principal Software Engineer
---

# Explicit domain names

## Context

Reduce the amount of author context needed to read code. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Use remainingCapacity for a limit calculation instead of temp2.
