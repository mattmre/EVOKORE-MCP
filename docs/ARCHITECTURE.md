# Architecture

The CLI loads user configuration before starting the router. A process uses stdio or Streamable HTTP. The router registers 40 native tools across 12 managers. The [catalog table](../README.md#native-tools) lists every name.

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

## Request flow

The server resolves the active discovery profile and combines native tools with child schemas. ProxyManager connects the child servers configured by the operator and namespaces their tools. SecurityManager evaluates proxy permission rules before dispatch. The advertised list can change as children connect or session visibility changes.

SkillManager walks the configured skill directory, skips symbolic links and ignores noncanonical filenames and placeholder names. It ranks candidates for workflow resolution. Build time composition data lives in `skill-graph.json`. TraitManager validates the separate advisory catalog when loading definitions.

See [tool discovery](TOOLS_AND_DISCOVERY.md) and [HTTP deployment](HTTP_DEPLOYMENT.md) for client and session behavior.
