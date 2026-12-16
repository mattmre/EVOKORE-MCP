---
id: review-compatibility-consumer
version: 1
name: Compatibility consumer
work_style: review
subject: Consumer contract review
requirement: Identify an existing consumer shape and compare its behavior before and after a changed
  public contract.
purpose: Ground compatibility findings in a real caller assumption.
applicability:
  phases:
    - review
  artifact_types:
    - source-code
    - configuration
    - change-set
  excluded_artifact_types:
    - binary
  conditions: The change modifies an exported schema, API, configuration key or response shape.
  exceptions: []
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/ORCHESTRATION FRAMEWORK/panel-of-experts/panels/code-refinement.md
      sha256: 11425e41eb3d51920a21444e0a3bb53c26f2ae6cd8d911cd670d05eb5fab82ba
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: "Step 3: SOLO — Independent Expert Reviews"
---

# Compatibility consumer

## Context

Ground compatibility findings in a real caller assumption. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Compare how a client handles an omitted field in both contract versions.
