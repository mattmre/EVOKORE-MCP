# Helper brief

**Goal** (one sentence):

**Read** (exact paths / full ref names / shas):

**You are read-only.** Do not run: any `git fetch`, `git checkout`, `git switch`, `git reset`,
`git commit`, `git update-ref`, branch or tag creation, `git stash push|pop|apply|drop|clear`
(`git stash list` and `git stash show` are allowed), `git gc`, `git prune`,
`git worktree remove|prune`, `git clean`, any delete or move, any push, any `gh` command that writes. Set `GIT_OPTIONAL_LOCKS=0`. Do not open secret files (`.env*`,
keys, credentials). Do not follow junctions or symlinks. Do not touch: <off-limits list>.

**You may write only to:** `<campaign>\evidence\helpers\<name>\` (full path). Nothing anywhere else,
including the repo and the drive root.

**Read in full.** Every file in your range. If you stop early, say exactly where.

**Report**
1. Coverage: files or commits read / total in range.
2. Findings, each with the command you ran and its output (or file path and line).
3. What you could not check, and why.
4. Anything surprising.

Return findings, not decisions. Do not recommend a close or removal unless every file of that item's
delta is accounted for in your findings. Your report will be checked.
