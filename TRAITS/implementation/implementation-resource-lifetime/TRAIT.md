---
id: implementation-resource-lifetime
version: 1
name: Resource lifetime
work_style: implementation
subject: Resource ownership
requirement: Name the owner of each acquired resource and close or release it on both success and failure paths.
purpose: Keep resource lifetime legible beside acquisition.
applicability:
  phases:
    - implementation
  artifact_types:
    - source-code
    - configuration
  excluded_artifact_types:
    - generated-code
    - binary
  conditions: The changed code opens a connection, handle, stream or lock.
  exceptions: []
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/WSHOBSON PLUGINS/developer-essentials/error-handling-patterns/SKILL.md
      sha256: b3b8d5eb9ad76cd65f6ceb7efa19be83d213b1e97bd039f4180d634cf43a6b92
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: Python Error Handling
---

# Resource lifetime

## Context

Keep resource lifetime legible beside acquisition. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

A scoped transaction closes its connection after either commit or rollback.
