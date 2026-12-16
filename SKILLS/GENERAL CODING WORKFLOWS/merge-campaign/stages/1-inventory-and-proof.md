# Inventory and proof

Produces `CATALOG.tsv`: one row per item, a verdict, and the evidence that earned it. Every later
stage (merge plan, closures, removal lists) reads this file; a claim that is not in it has not been
proven.

This stage changes no branch, worktree or file in the repo; its only writes are the logged fetches
named below. It is the inventory stage of the workflow in `SKILL.md` and can also be run alone.

## Non-negotiables

1. **Read-only, for real.** Set `GIT_OPTIONAL_LOCKS=0`. No checkout, switch, reset, stash, commit,
   gc, prune or `fetch --prune` in any existing worktree. One fetch is allowed at the start, after
   saving `git for-each-ref` output, as `git -c fetch.prune=false fetch --no-prune origin` (a bare
   `git fetch` prunes when the repo's config says so). Before it, read
   `git config --get-all remote.origin.fetch`: if the answer is anything other than the single line
   `+refs/heads/*:refs/remotes/origin/*`, do not fetch - another refspec can overwrite local branches
   - and put it to the owner. The same check comes before every later fetch in the campaign. The fetch is
   logged. The one exception is the fetch of
   a fork PR's head described below, also logged. Only the lead agent fetches: helpers run no fetch
   at all, and their brief says so; a "read-only" helper once ran `git fetch --prune` and dropped
   two refs.
2. **Commit identity is not content proof.** "Not an ancestor" does not mean unmerged; "same PR"
   does not mean nothing was added later; "same file name" does not mean same code. Prove by content.
3. **Newer does not win.** A difference between an older and a newer copy is a marker to investigate.
   Read both sides. Neither is the survivor until the code says so.
4. **Sampling cannot produce "safe".** A verdict that permits a close or a removal needs every file
   of the item's delta accounted for. A partial read yields `UNKNOWN`, with the coverage stated.
5. **Unknown is kept.** A check that could not be run is a failed check.
6. **Stay inside the scope the owner named.** Only the drives and folders in the charter, addressed
   by name - never enumerate all drives. Never open secret files (`.env*`, key stores, credentials);
   list them by name and size only. Never follow junctions or symlinks.
7. **Numbers come from scripts.** Every count, size and total is computed and written to a file, then
   quoted. Sizes come from disk, not from git's summary lines. Counts include the root item.

## 1. What to catalogue

Resolve the remote, the owner/name and the default branch from the remote itself. Then list, each
with full name and full sha:

| class | how |
|---|---|
| local branches | `git for-each-ref refs/heads` with upstream and ahead/behind against the target |
| remote branches | `git for-each-ref refs/remotes` |
| tags and other refs | `git for-each-ref` for everything else (archive, rescue, custody, PR refs) |
| pull requests | `gh pr list --repo OWNER/NAME --state all --limit 1000 --json number,state,headRefName,headRefOid,baseRefName,mergeCommit` (the default limit is 30); if the row count equals the limit, raise it or use `gh api --paginate` until it does not |
| worktrees | `git worktree list --porcelain`, including ones on other paths; per worktree: HEAD, `git status --porcelain=v2 --ignored`, counts of modified / untracked / ignored |
| stashes | `git stash list`; for each, the three parents (`^1` base, `^2` index, `^3` untracked) |
| uncommitted state of the primary checkout | modified, untracked and ignored paths with sizes |
| unreachable work | `git fsck --unreachable --no-reflogs` (do not use `--lost-found`, it writes), and reflog entries not reachable from any ref |
| sibling copies | other clones, exported trees, "compare" or "backup" folders of the same repo within scope |
| submodules, LFS | declared paths and whether they are initialised |

Write the raw outputs to `inventory\` in the campaign folder. Record the time; PR state older than
15 minutes is re-queried before anyone acts on it.

## 2. The proof ladder

For each item that carries commits or files, climb until a rung settles it. Record which rung did.

| rung | test | what it proves |
|---|---|---|
| 1 | `git merge-base --is-ancestor <tip> <target>` | absorbed whole |
| 2 | tip equals a merged PR's `headRefOid`, and that PR's `baseRefName` is the target (or its base was itself proven in the target) | landed whole through that PR (squash-safe). A PR merged into a feature branch is not in the target. If the tip moved after the merge, only the later commits are open |
| 3 | `git merge-tree --write-tree <target> <tip>` exits 0 and prints a tree equal to `git rev-parse <target>^{tree}` | merging would add nothing (holds for squash-merged branches too) |
| 4 | `git cherry <target> <tip>` | which commits have a patch-equivalent in the target; leads only, squash merges defeat it |
| 5 | blob test: for each file the item changed since its merge-base, is that blob id among `git rev-list --objects <target>`? Repeat with line endings normalised | which exact file versions were ever in the target |
| 6 | line test: for lines the item adds that the target file lacks, `git log -S"<line>" --no-textconv --no-ext-diff <target> -- <file>` | whether that code was ever in the target, and when it left |
| 7 | read the code on both sides | what the remaining difference does |

Rungs 1-3 can close the question. Rungs 4-6 only shrink the set that must be read. Whatever is left
after rung 6 is **unique content** until rung 7 says otherwise.

Notes on the rungs: a `merge-tree` exit above 1 is an error, not a conflict, and settles nothing. Run
rung 6 from a script file, with the line read from a file, so quotes and special characters in the
line do not change the search. For rung 5's second pass, compare `git hash-object` of each side after
stripping carriage returns. In a shallow or partial clone, rungs 5 and 6 and `fsck` see only part of
history: say so and mark the rows `UNKNOWN`. A PR from a fork has no branch on origin; fetch
`refs/pull/<n>/head` to read it. That is one more fetch than the single one this stage allows: run it
as `git -c fetch.prune=false fetch --no-prune origin refs/pull/<n>/head` (no destination, so it writes
only `FETCH_HEAD` and creates no branch), and log it as its own row.

Rules for rung 7:

- **Coverage is stated for the judge's reading too**: files read of files in the delta, per item.
- **Present means wired.** A function that is defined in the target but has no production caller is
  not "already there". Check the call sites, the registration, the route, the export, and record the
  caller's file and line.
- **Judge an item by its own delta** against its merge-base, then read what the target did to those
  same lines afterwards. An old branch can look like it removes fixes it simply never had.
- **Same subject in two places**: diff the two versions directly and record what each has that the
  other lacks. Do not pick by date.
- **Uncommitted, ignored and stash content** is compared by file hash against every ref, file by
  file. "The stashes are all on the remote" has been wrong when two files matched no commit.
- **Loose and unreachable objects** that match nothing are copied out into the campaign folder and described (one that may hold
  secrets is described by type and size only, and copied only on the owner's choice) before anyone
  proposes pruning. Compare definition names against the target and all branches to find what exists
  nowhere else.

`git merge-tree --write-tree` writes tree and blob objects into the repository's object store. Either
log that the dry runs added objects, or run them with `GIT_OBJECT_DIRECTORY` set to a folder under the
campaign's `scratch\` (create it first) and `GIT_ALTERNATE_OBJECT_DIRECTORIES` pointing at the real
`.git\objects`, and confirm on first use with `git count-objects -v` that the real store did not
change. Set the two variables for that command only; in a shell where they persist, unset them
straight after, or later commands write to the wrong store. Result trees from an isolated run do not
exist in the real repo.

## 3. Verdicts

| verdict | meaning | may it lead to a close or removal? |
|---|---|---|
| `ABSORBED` | rung 1, 2 or 3 passed | yes, through the owner |
| `SUPERSEDED` | both versions read; the survivor is named; the diff to the loser is recorded | yes, through the owner |
| `UNIQUE-WANTED` | holds work not in the target that should land | no - goes to the merge plan |
| `UNIQUE-UNDECIDED` | holds work not in the target; value unclear | no - goes to a decision round with analysis |
| `EMPTY` | no commits, no files, no links inside | yes, through the owner |
| `REGENERABLE` | build output or cache, and the command that rebuilds it is named | yes, through the owner |
| `PROTECTED` | primary checkout, tool-owned, off-limits, in use, or named in an open ledger row | no |
| `UNKNOWN` | a check failed, was skipped or was partial | no |

Each row also records: the rung, the evidence file, what was not checked, and who checked (helper or
judge).

## 4. Using helpers

Fan reading out to cheaper helpers, one area per helper, and keep the judging.

- The brief states: read-only rules above, the exact paths or refs, that every file of the delta is
  read in full, and that the report must give **coverage** ("read 62 of 62 files") and quote the
  command output behind each claim. Helpers write only to a named folder under the campaign folder,
  by full path.
- A helper's verdict is a lead. Before it enters the catalogue the judge re-runs the deciding command
  for every row that would permit a close or removal, and spot-checks the rest (at least one row in
five, and never fewer than five; the number checked is recorded). Helpers have stopped
  after 2 of 62 files, labelled main-branch code as unique, and recommended a close their own findings
  argued against.
- A second helper's agreement is not verification. A command output is.

## 5. Done means

- every ref, PR, worktree, stash and in-scope folder has a row;
- every row has a verdict, a rung and an evidence path, or is `UNKNOWN` with the reason;
- totals in the summary are computed from the file and reconcile (rows by class add up to the row
  count);
- the summary states what was not read and what could not be checked;
- nothing was changed by this stage except the logged fetches (and dry-run objects, if logged).

Hand `UNIQUE-WANTED` rows to `stages/3-merge-rehearsal.md`, `UNIQUE-UNDECIDED` rows to a decision
round, every candidate to `stages/2-prior-work-and-rescue-ledger.md`, and
`ABSORBED` / `SUPERSEDED` / `EMPTY` / `REGENERABLE` rows to `stages/4-owner-gated-cleanup.md`.
