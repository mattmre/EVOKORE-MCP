---
name: orch-handoff
description: Generate a session wrap summary documenting state, decisions, and recommended next steps
category: Orchestration Framework
metadata:
  version: "1.0"
  source: "evokore-orchestration"
  original_command: "/handoff"
  tags: ["orchestration", "command", "handoff", "session-wrap", "continuity"]
model: haiku
routing-task: summarization
---

# Orchestration Handoff

Use `orch-handoff [notes]` to summarize current tasks, decisions, blockers and next steps. This complements `session-wrap` (git, debt and evidence).

## Context budget

Do not read `CLAUDE.md`. Do not read session logs; step 4 only appends to one.

1. Use current session state first. For missing facts, read only relevant rows from status, task, decision, plan or priority files: at most the first 40 lines of each needed file (last 40 lines for a decision log), 12 KB combined. Do not load all five automatically. Skip a missing file and name it.
2. Identify completed and active tasks, changed decisions, blockers and plan changes. Missing files or evidence stay explicit; no activity yields a minimal handoff.
3. Report prioritized, unblocked next actions and any required user decision. Preserve unresolved work and precise first resume commands.
4. Display the summary and append it to the session-wrap log. Create a missing log with a header. Do not change git/publication permissions.

Include session time (unknown if not measured), completed/active task IDs, decisions and rationale, blockers/mitigations, next steps and operator notes. Link prior decisions and evidence instead of copying them. Check task statuses, decision rationale and actionable resume steps before writing.

## Staleness & Redaction Rules (2026-12 Update)

- Always stamp the exact **ISO date/time and HEAD commit SHA** at the top of the handoff, and explicitly warn the next session that repository state (branches, PRs, issues) may have moved since writing and must be re-verified before acting.
- Store ad-hoc session handoffs in the OS temporary directory (`$TMPDIR` / `%TEMP%`) unless the project maintains a dedicated tracked handoff ledger.
- **Redact every secret, token, API key, credential, and PII value** (`<REDACTED>`) before writing handoff notes.
- Name the exact recommended skills for the next session instead of duplicating full specs or diffs already in git.
