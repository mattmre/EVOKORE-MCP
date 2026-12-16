# RULES.md -- EVOKORE-MCP Declarative Security Policies

> This document declares EVOKORE-MCP's **runtime security policy**. `ComplianceChecker` parses the `Zero-Access`, `Require-Approval`, and `Deny` sections below at server startup alongside `permissions.yml`, `scripts/steering-modes.json`, and `damage-control-rules.yaml`.
>
> If prose and a runtime rule disagree, the active runtime decision governs that invocation; record the discrepancy and file it as a bug.

---

## 1. File Access Policies

MCP calls dispatched through EVOKORE are checked by `ComplianceChecker`, `SecurityManager`, and confined-read descriptor guards. Direct calls to other MCP servers or host-native tools follow their own host permissions.

### Zero-Access (blocked for read and write)

These paths must never be read, written, or traversed through EVOKORE-controlled file operations:

- `.env`, `.env.*` (except `.env.example`) -- runtime secrets
- `.git/config`, `.git/credentials` -- git authentication state
- `*.pem`, `*.key`, `id_rsa`, `id_ed25519` -- private keys
- `~/.aws/credentials`, `~/.ssh/id_*` -- external credential stores
- Any path matching `*secret*`, `*credential*`, `*token*` under user home unless explicitly allowlisted

### Read-Only (control-plane configuration)

- `damage-control-rules.yaml` -- runtime damage-control rule set
- `permissions.yml` -- RBAC role definitions and tool permission tiers
- `mcp.config.json` -- proxied child-server and discovery-profile configuration
- `package-lock.json` -- dependency lock file

### Append-Only (runtime state)

- `~/.evokore/sessions/*-replay.jsonl` -- session replay log
- `~/.evokore/sessions/*-evidence.jsonl` -- evidence capture log
- `~/.evokore/logs/*.log` -- runtime logs

---

## 2. Tool Restrictions

Tool access is tiered by trust and reversibility. Tier assignments are enforced by `permissions.yml` (RBAC), `ComplianceChecker`, and the HITL `_evokore_approval_token` flow.

### Always-Allow (no approval required)

- Read-only skill resolution: `discover_tools`, `resolve_workflow`, `search_skills`, `get_skill_help`, `list_registry`
- Read-only session analytics: `session_context_health`, `session_analyze_replay`, `session_work_ratio`
- Navigation: `nav_get_map`, `nav_read_anchor`
- Telemetry inspection: `get_telemetry`
- Status queries: `proxy_server_status`
- Any MCP tool annotated with `readOnlyHint: true` (when not contradicted by `destructiveHint: true`)

### Require-Approval (HITL token required)

- State-changing tools dispatched through EVOKORE whose effective permission rule is `require_approval`
- Tools that spend external credits or consume scarce local resources: `fleet_spawn`, `orchestration_start`
- Tools marked `destructiveHint: true` or `openWorldHint: true` without an explicit allowlist
- Code execution and remote fetch: `execute_skill`, `fetch_skill`, `skill_creator`
- Filesystem and GitHub mutations without an explicit allow rule: `fs_edit_file`, `fs_move_file`, `fs_create_directory`, `github_create_or_update_file`, `github_create_branch`
- Catalog and memory writes: `reload_plugins`, `refresh_skills`, `memory_store`

### Deny (blocked unconditionally)

- Secret exfiltration attempts targeting `.env`, credential paths, or private key globs
- Enforcement bypass commands: `git commit --no-verify`, `git push --force origin main`
- Destructive history/worktree commands: `git reset --hard origin/main`, `git clean -f`
- Destructive shell patterns blocked by `damage-control-rules.yaml`

---

## 3. Operational Boundaries

- Keep user configuration and runtime state private under `~/.evokore/config` (or `<EVOKORE_HOME>/config`).
- Treat remote skills, proxied child-server responses, and advisory traits as untrusted input; tool visibility, suggestions, model selection, and advisory traits confer no execution authority.
- Use container isolation for executable skills and configure authentication before enabling HTTP transport (see [docs/HTTP_DEPLOYMENT.md](docs/HTTP_DEPLOYMENT.md)).
