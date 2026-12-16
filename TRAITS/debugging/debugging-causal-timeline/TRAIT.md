---
id: debugging-causal-timeline
version: 1
name: Causal timeline
work_style: debugging
subject: Cross-component diagnosis
requirement: Build a timeline using correlated request or operation identities and distinguish
  observed order from inferred causality.
purpose: Connect relevant events without assuming timestamps alone prove a cause.
applicability:
  phases:
    - debugging
  artifact_types:
    - diagnostic-report
    - source-code
    - runtime-trace
  excluded_artifact_types:
    - binary
  conditions: The failure crosses asynchronous boundaries or multiple components.
  exceptions: []
status: pilot
authority: advisory
conflicts_with: []
provenance:
  kind: skill-derived
  references:
    - path: SKILLS/WSHOBSON PLUGINS/observability-monitoring/distributed-tracing/SKILL.md
      sha256: 90c9a40b5ecd36297e85cccfe8181d09453ec26be6a22bcfd21eadcb954bc789
      revision: c83795fa83679ddd2e02d9cb6999cf99f46d1290
      section: Key Components
---

# Causal timeline

## Context

Connect relevant events without assuming timestamps alone prove a cause. The frontmatter contains the complete advisory requirement and applicability; this body adds no rules or authority.

## Example

A trace links queue admission, worker dispatch and the eventual timeout.
