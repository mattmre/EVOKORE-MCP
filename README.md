# EVOKORE-MCP 3.2.0

Connect an MCP client to one TypeScript server for curated software-factory skill search, multi-tier orchestration workflows, and access to configured child servers. Start locally over stdio. Use Streamable HTTP for a managed deployment.

## Try it from source

Use Node.js 20 or later and npm 10 or later. Run these commands in the checkout.

```sh
npm ci
npm run build
node dist/cli.js --init
node dist/cli.js --version
```

Configure your MCP client to launch `node` with the absolute path to `dist/cli.js` followed by `--stdio`. The initial configuration has no child servers or remote registries. Call `search_skills` with `{"query":"cross-model-software-factory"}`, then `get_skill_help` with `{"skill_name":"cross-model-software-factory"}`.

See [setup](docs/SETUP.md), [examples](docs/USAGE.md) and the [documentation index](docs/README.md).

## Curated software-factory skill library (60 skills)

This release ships **60 curated, upstream-checked canonical skills** focused on real software-factory engineering, cross-model validation, repo hygiene, UI prototyping, and DevOps security — trimming over 210 legacy tutorial and unused third-party skills so semantic discovery stays sharp:

- **Cross-Model Software Factory & Orchestration (28):** `cross-model-software-factory` (5-tier advisory/council/coordinator/swarm/cross-family validation architecture), `compound-lesson-capture`, `panel-of-experts` (**21 curated software-engineering panels**), `handoff-protocol`, `aep-framework`, `agent-archetypes`, `tool-governance`, `policy-pack-v1`, `improvement-cycles`, `workflow-templates`, `orchestration-schemas`, index/command registries, and 15 non-duplicate `orch-*` / factory commands (`orch-plan`, `orch-tdd`, `orch-verify`, `orch-e2e`, `orch-build-fix`, `orch-refactor`, `orch-review`, `orch-docs`, `orch-panel`, `orch-research`, `orch-handoff`, `orch-status`, `orch-tasks`, `agent-spawn`, `workflow-run`).
- **EVOKORE Core Factory Extensions (7):** `master-workflow-555`, `agentic-jujutsu`, `anti-slop`, `brutal-honesty-validation`, `verification-quality`, `sparc-methodology`, and `skill-audit-cleaner` (Agent Skills Open Spec + prose-to-checkable-rules audit).
- **Coding, Sprawl Control, Prototyping & Security Workflows (13):** `merge-campaign`, `repo-sprawl-merge-cleanup` (with 100+ GB multi-machine subagent sprawl & bundle recovery), `interactive-mockup-studio` (near-finished working-copy UI variants + anti-slop rubric), `agent-supply-chain-audit`, `arch-aep-runner`, `implementation-session`, `pr-manager`, `pr-merge-factory`, `session-wrap`, `security-review`, `docs-architect`, `repo-ingestor`, and `planning-with-files` (upgraded to `v3.33.0`).
- **Architecture, Planning & Bug Diagnosis Adapters (6, MIT):** `improve-codebase-architecture`, `zoom-out`, `to-issues`, `to-prd`, `github-triage`, and `triage-bug`.
- **Developer Tools & Engineering Reference Gems (6, Apache-2.0 / MIT):** `mcp-builder` (upgraded for MCP TypeScript SDK v2), `skill-creator`, `webapp-testing`, `parallel-debugging`, `architecture-decision-records`, and `postmortem-writing`.

Only exact `SKILL.md` entries are indexed, and template placeholder names are rejected automatically. Panel notes, references, and JSON templates remain non-indexed reference material. The [trait catalog](TRAITS/README.md) offers 100 optional preferences.

## Native tools

The catalog registers 40 tools across 12 managers. `skill_creator` requires a filesystem child. Role and steering restrictions affect visibility. [Discovery](docs/TOOLS_AND_DISCOVERY.md) explains how to find additional child tools.

| Manager | Registered tools | Names |
| --- | ---: | --- |
| SkillManager | 13 | `resolve_model_role`, `docs_architect`, `skill_creator`, `resolve_workflow`, `search_skills`, `get_skill_help`, `discover_tools`, `proxy_server_status`, `refresh_skills`, `fetch_skill`, `list_registry`, `execute_skill`, `describe_tool` |
| ClaimsManager | 4 | `claim_acquire`, `claim_release`, `claim_list`, `claim_sweep` |
| FleetManager | 4 | `fleet_spawn`, `fleet_claim`, `fleet_release`, `fleet_status` |
| MemoryManager | 3 | `memory_store`, `memory_search`, `memory_list` |
| OrchestrationRuntime | 3 | `orchestration_start`, `orchestration_stop`, `orchestration_status` |
| SessionAnalyticsManager | 4 | `session_context_health`, `session_analyze_replay`, `session_work_ratio`, `session_trust_report` |
| TelemetryManager | 2 | `get_telemetry`, `reset_telemetry` |
| WorkerManager | 2 | `worker_dispatch`, `worker_context` |
| NavigationAnchorManager | 2 | `nav_get_map`, `nav_read_anchor` |
| PluginManager | 1 | `reload_plugins` |
| FactoryWorkItemManager | 1 | `factory_workitem` |
| TraitManager | 1 | `traits` |

## Project information

Read the [changelog](CHANGELOG.md), [runtime policy](RULES.md), [security policy](SECURITY.md), [support guide](SUPPORT.md) and [contribution guide](CONTRIBUTING.md). See the [MIT license](LICENSE), [notices](NOTICE) and [third-party terms](THIRD_PARTY_LICENSES.md).
