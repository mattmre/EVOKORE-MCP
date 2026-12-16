# Usage

After [setup](SETUP.md), send these tool calls from an MCP client.

| Tool | Arguments | Result |
| --- | --- | --- |
| `search_skills` | `{"query":"docs-architect"}` | Ranked skill matches |
| `get_skill_help` | `{"skill_name":"docs-architect"}` | Description and instructions |
| `resolve_workflow` | `{"objective":"orch-review"}` | Up to three relevant workflows |
| `proxy_server_status` | `{}` | Build and child connection information |
| `refresh_skills` | `{}` | Index refresh after local edits |

For a new skill, create `SKILLS/Category/my-review/SKILL.md` with YAML frontmatter containing a concrete `name` and a descriptive `description` followed by instructions. Refresh the index and search by name. Rebuild the graph with `npm run skill-graph`. Keep secrets outside skill files.
