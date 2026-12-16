---
name: session-wrap
description: Use when ending a coding session — tilldone, evidence tail, next-session OPEN count, and CLAUDE.md only for proven repeats. Do not dump the whole session into CLAUDE.md.
model: haiku
routing-task: summarization
---

# Session Wrap

Summarize existing work into an evidence-backed handoff; do not restart research.

## Context budget

The conversation already in this session is the record. Do not read `CLAUDE.md`, session logs, skill script sources or the whole evidence file unless a step below names them. Cap every file read at 40 lines. Do not load another skill unless step 5 says to.

1. List this session's open task items from your project's task tracker or active checklist without dumping unrelated logs into context. Close only proven completed work.
2. Read the last 20 evidence-tail records only, 12 KB combined. Report missing evidence. Never sweep transcripts, other sessions or archives.
3. Run your target repository's block-flag or debt-ledger audit script (if configured) for advisory OPEN debt without dumping script source. Update a debt row only with evidence; historical block flags are not merge authority.
4. Check `git status --short` and `git diff --stat`. Read at most the first 40 lines of the current handoff; expand only a needed row. Preserve unresolved tasks and exact resume commands.
5. Commit/push/PR only within existing user authorization. Invoke `pr-manager` only when a PR is wanted, and retain its validation duties. Open CLAUDE.md only to add a proven repeat; no diary.

Report command exit codes, tests and limitations, changed files and why, OPEN debt, and the first resume action. Link existing receipts. If evidence is insufficient, state what is missing and read only the needed source.

Checkpoint, then `/clear` or start fresh when switching unrelated tasks. Check `/context` or context budget checks before large work units. Cheap routing does not itself shrink inherited context.
