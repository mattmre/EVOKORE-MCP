---
name: pr-manager
description: Use when reviewing, testing, linting, or preparing a merge for an open or closed PR — run the local gate, keep Actions out of the merge decision, and document debt honestly.
model: sonnet
routing-task: coding
---

# PR Manager

Operator OS for PRs. Do **not** wait on GitHub Actions. Do **not** invent work to fill a review.

## When to use this skill

Use when the user asks to review, land, or clean a PR, or when session-wrap says uncommitted work needs a PR.

## Executable checklist (run these)

1. **Local gate (canonical):**
   ```bash
   npm run ci:local
   ```
   or at least: `npm run build` + `python3 scripts/smoke_pipeline.py` + targeted `npx vitest run` on files you touched.
   Actions / self-hosted runners are **not** a merge gate.

2. **Damage-control:** do not force-push protected refs, do not `git clean -fdx`, do not rewrite `main`. Use `.commit-msg.txt` + `git commit -F` if the hook false-positives on commit text.

3. **PR body** must include the repo sections: `## Description`, `## Type of Change`, `## Testing`, `## Evidence`. If claiming complete: `EVIDENCE:` and `SMOKE:` pointing at **runtime** commands, plus `## Brutal Honesty` (stubs, partials, untested paths).

4. **Risk routing** (block merge until done):
   - Auth / tokens / RBAC / crypto / secrets → security pass
   - Schema / migrations → call it out; do not silent-migrate
   - 10+ files or public API → architecture note in the PR

5. **Comments:** fix or explicitly defer with `DEFERRED_SCOPE` / next-session. Do not close threads with “later” and no row.

6. **Merge:** only after local gate green. Squash-merge is this repo’s norm; local branch will not be an ancestor — `git branch -D` after GitHub squash, not `-d`.

## Non-goals

Do not file issues/PRs from agent worktrees unless `EVOKORE_AUTO_FILE_PRS=true`. Do not add the `security` / `release` labels without operator OK.

## Per-PR Merge Gate Checklist

Before recommending any PR as ready to merge, verify and record at the exact head commit SHA:
- Clean diff scoped to the stated task with zero unintended files, secrets, PII, or CRLF regressions.
- Local build, typecheck, and affected test suites run and passing (explicitly list any check not performed).
- Independent review (ideally cross-model via `cross-model-software-factory` or fresh reviewer session) recorded as `PASS`.
- Explicit human operator approval obtained before merging, tagging, or deleting branches.
