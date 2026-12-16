---
id: review-interleaving-witness
version: 1
name: Interleaving witness
work_style: review
subject: Concurrency review
requirement: Describe a concrete ordering of concurrent operations that produces the reported
  shared-state failure.
purpose: Distinguish an evidenced race from generic concurrency concern.
applicability:
  phases:
    - review
  artifact_types:
    - source-code
    - configuration
    - change-set
  excluded_artifact_types:
    - binary
  conditions: A finding alleges a race, lost update or ordering defect.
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

# Interleaving witness

## Context

Distinguish an evidenced race from generic concurrency concern. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

Two readers observe the same version before both write conflicting updates.
