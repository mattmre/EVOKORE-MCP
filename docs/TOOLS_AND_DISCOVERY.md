# Tools and discovery

`EVOKORE_TOOL_DISCOVERY_MODE` defaults to `dynamic` when unset or empty. The server lists eligible native tools and exposes child tools as needed. Use `discover_tools` with a `query` to find matching tools. Child names take the form `serverId_toolName`. A hidden child tool can still be called by its exact name, subject to permissions.

Set `EVOKORE_TOOL_DISCOVERY_MODE=legacy` for clients that require the full eligible list. This overrides profile selection. Role, steering and prerequisite checks still apply.

## Profiles

In dynamic mode `EVOKORE_DISCOVERY_PROFILE` selects a named profile before `discovery.activeProfile` in [configuration](../mcp.config.json). With no selection the built-in default applies. An unknown environment selection falls back to the built-in default.

The supplied profiles are `coding`, `research`, `voice`, `operator`, `legacy-full` and `legacy-dynamic`. An `alwaysVisible` list describes tools to show when available. Selecting a profile does not install a child server or grant permissions. Skill annotations are advisory. Use [the native table](../README.md#native-tools) to check names.
