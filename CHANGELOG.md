# Changelog

## v3.2.0

- **Dynamic discovery by default:** Adds discovery profiles, orchestration runtime, claims, memory, workers, and 100 advisory traits.
- **Strict skill indexing:** `SkillManager` now indexes exact case-sensitive `SKILL.md` filenames only, skips symlinked `SKILL.md` entries, and rejects template placeholder names locally and remotely.
- **Curated 60-skill software-factory library:** Replaces bloated third-party tutorial packs with 60 high-signal, sanitized software-factory skills and 21 curated software-engineering review panels:
  - Added 5 new DevOps & software-factory skills: `cross-model-software-factory`, `interactive-mockup-studio`, `skill-audit-cleaner`, `compound-lesson-capture`, and `agent-supply-chain-audit`.
  - Refined `repo-sprawl-merge-cleanup` and `merge-campaign` for 100+ GB multi-machine subagent sprawl, bundle verification, and phased disk-space recovery.
  - Upgraded upstream skills to latest verified releases: `mcp-builder` (MCP TypeScript SDK v2, `ca45fc49`), `planning-with-files` (`v3.33.0`, `15109ceb`), `postmortem-writing` (`3276341f`), `architecture-decision-records` (`0874a27b`), and December 2026 improvements across `orch-tdd`, `orch-handoff`, `orch-review`, and `triage-bug`.

## v3.1.0

Added file-backed session persistence and an OpenAI-compatible speech provider.

## v3.0.1

Added Streamable HTTP serving, OAuth bearer validation and plugin reload support.

## v3.0.0

Introduced MCP resources and prompts, tool annotations, skill refresh, rate limiting and session dashboard support.
