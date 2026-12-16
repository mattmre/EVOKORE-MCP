---
id: architecture-runtime-boundary
version: 1
name: Runtime boundary
work_style: architecture
subject: Environment-dependent design
requirement: Separate deployment assumptions from domain guarantees and name the configuration or
  adapter that supplies each assumption.
purpose: Keep environmental coupling visible to implementers.
applicability:
  phases:
    - planning
    - design
  artifact_types:
    - design-document
    - source-code
    - api-contract
  excluded_artifact_types:
    - generated-code
    - binary
  conditions: A design depends on host paths, credentials, process layout or deployment topology.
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

# Runtime boundary

## Context

Keep environmental coupling visible to implementers. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

The deployment supplies an absolute storage root through configuration.
