---
id: documentation-prerequisite-chain
version: 1
name: Prerequisite chain
work_style: documentation
subject: Setup instructions
requirement: State the prerequisites and ordered setup steps needed for the documented result,
  including the observable completion signal.
purpose: Let a new reader follow a setup sequence without guessing missing steps.
applicability:
  phases:
    - documentation
  artifact_types:
    - documentation
    - api-reference
    - guide
  excluded_artifact_types:
    - generated-code
    - binary
  conditions: A guide documents initial installation, setup or onboarding.
  exceptions:
    - Documenting a command does not authorize executing or installing it.
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/GENERAL CODING WORKFLOWS/docs-architect/SKILL.md
      sha256: a5c4840ffdc76d08badf4e0e121c3df6d781c9e1fc64f8323b5a5d10631649d8
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: 1. Documentation Overhaul Project
---

# Prerequisite chain

## Context

Let a new reader follow a setup sequence without guessing missing steps. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

List the required runtime before the command that starts the server and its ready message.
