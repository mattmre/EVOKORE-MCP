# Merge and cleanup plan - <repo> - <YYYY-MM-DD>

Status: DRAFT - nothing merged, pushed or deleted. Evidence folder: `<absolute path>`.

## 1. Inventory (from `inventory/INVENTORY.md` and the folder scans; reference.md sections 3-4)

| item | count | notes |
|---|---:|---|
| worktrees (registered / missing / dirty) | | |
| local branches (local-only / not in target) | | |
| remote branches | | |
| stashes / dangling commits | | |
| open PRs | | |
| candidate folders (bytes, hardlink-aware) | | |
| reparse points (outside targets) | | |

Index files unchanged by the scan: yes/no. Live use found: <none / list>.

## 2. Owner rulings and protections in force

| ruling | source (file:line or date + quote) | effect |
|---|---|---|
| | | |

## 3. Verdicts

| item | kind | verdict | evidence file | note |
|---|---|---|---|---|
| | | KEEP / PROTECTED / CUSTODY / OUT-OF-SCOPE / SALVAGE / ABSORBED / SUPERSEDED / EMPTY / REGENERABLE / ARCHIVED | | |

Parallel variants found: <groups, survivor chosen, diff recorded where>.

## 4. Landing strategy

Chosen: <integration branch + PR / cherry-pick salvage / fast-forward / retarget held PRs>.
Why: <...>. Rejected alternatives and why: <...>.

Salvage list (cherry-pick -x order):
| # | source | commits | target | re-proof after |
|---|---|---|---|---|

PRs affected: <auto-MERGED by ff? auto-CLOSED by base deletion? retarget plan>.

Stacked PRs (open PRs whose `base` is a branch or remote branch this plan would delete; reference.md
9 check 26): <none / PR numbers, current base, retarget-first step and who said so, or the owner's
words accepting closure>. PR inventory: `gh pr list --repo OWNER/NAME` per remote, `queried_at`
<time>; re-query within 15 minutes before any remote delete (check 23).

## 5. Phases (each: own list, own "Yes, all N", own receipt)

| phase | content | rows | bytes | preservation reference | status |
|---|---|---:|---:|---|---|
| 0 preserve | archive refs, bundle, snapshots, copies, zips | | | | |
| 1 zero-risk | EMPTY, REGENERABLE, clean ABSORBED worktrees | | | | |
| 2 archive-then-remove | ARCHIVED folders/worktrees | | | | |
| 3 salvage | cherry-picks, then sources | | | | |
| 4 landing | push/PR per section 4 | | | | |
| 5 held work | owner decides per item | | | | |
| 6 debris | merged local branches; remote branches only with owner words | | | | |

## 6. Gotchas checked

Copy section 13 of reference.md here and tick each line, with evidence where it applies. Include
the stacked-PR-base, PR-inventory-freshness, archive-ref-holds-worktree-HEAD, oid-pin, `delete_form`
and secrets-in-archives lines. Evidence folder is outside the repo or git-ignored: <yes, how proved>.

## 7. Open questions for the owner

| # | question | answer (owner's words) |
|---|---|---|

## 8. References to repoint after removal

| file:line | old path | new (archive) path |
|---|---|---|
