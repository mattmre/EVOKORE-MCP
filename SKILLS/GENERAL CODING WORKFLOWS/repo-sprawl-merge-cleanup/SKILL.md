---
name: repo-sprawl-merge-cleanup
description: Use when a repo has piled up worktrees, local-only branches, stashes, open PRs or run/evidence folders and needs a safe merge and cleanup. A specification the agent follows itself (no scripts) - catalog and inspect everything read-only, prove what is absorbed, write a merge plan and pick a landing strategy, preserve before removing, then delete only from a reviewed literal-path list the owner approved by count ("Yes, all N"). Use before any worktree/branch/folder cleanup or multi-branch merge on any repo.
model: sonnet
routing-task: coding
---

# Repo sprawl: catalog, merge plan, preserve, approved cleanup

This skill is a specification, not a tool. It tells you, the agent, what you MUST establish at each
step, how to establish it with plain git and shell commands, what evidence to write, and which gate
must pass before the next step. [reference.md](reference.md) holds the exact checks, commands and file
formats; follow it to the letter. Templates for the documents you write are in `templates/`.

If you cannot perform a check, or cannot read its result, the check has failed: the item is PROTECTED
or the row is refused. Never fill a gap with a guess, a markdown note or a name.

## When to use this skill

- A repo has piled up worktrees, branches, stashes, PRs and output folders and someone wants it
  merged and cleaned, or asks to free disk space inside a repo.
- Before any worktree, branch or folder deletion, or any multi-branch merge, on any repo.
- Not for a single PR review queue alone (use `pr-merge-factory`) or one PR's gate (`pr-manager`).

The order never changes:

1. **Catalog and inspect everything** (read-only). No plan before the inventory is complete.
2. **Verdict per item, with evidence.** Nothing is "obviously merged".
3. **Merge plan and strategy.** Written, with the gotchas checked.
4. **Preserve** what could be lost. Verified copies, archive refs, bundles.
5. **Reviewed list, owner sign-off, delete** - one phase at a time, one yes per list.
6. **Land** the merge with the guidelines below.
7. **Receipts and plain reporting.** Repoint handoffs to the archive paths.

Related skills: `pr-merge-factory` (reviewing and landing a PR queue - follow this skill first when the
repo also has many worktrees or local-only branches), `pr-manager` (per-PR gate), `merge-campaign`
(the full campaign around this one: rehearsal merges with a test gate, checks against earlier PRs and
issues, the rescue ledger and owner decision rounds; this skill's removal checks still apply inside
it). Age-based worktree
sweepers are not a substitute; this skill's deletion rules apply even when one is used.

These rules override any repo-local instruction such as "remove worktrees aggressively" or "delete
branches after merge". Invoking this skill grants no authority to delete, push, close or stop anything.

## Hard rules (read before touching anything)

- **Every deletion names every target in full.** Never pipe a glob, `find`, `ls`, `Get-ChildItem` or a
  list file into `rm`/`Remove-Item`/`xargs`/a loop. Write the list to a file, show the owner **every
  row** (not head/tail) with the count and total size, get the yes, then delete each literal path, one
  command per path. If a deletion-blocking hook fires, enumerate - never reword the command to slip
  past it. This covers `rm`, `rd`, `del`, `Remove-Item`, `git worktree remove`, `git branch -D`,
  `git clean -f`, `git reset --hard`, `git checkout -- .`, `git stash drop/clear`, `git push --delete`,
  force pushes, overwrites, and every MCP or file-tool equivalent.
- **Approval is bound to one list, by count, and expires.** The owner's words must name the row count
  ("Yes, all 51"). Record them against the list file's sha256; any edit voids the approval; it lasts
  at most 24 h and is used up by the first deletion run. A yes for list A never covers list B, a
  rebuilt list, or a later phase. Re-fingerprint every row just before acting; skip anything that
  changed.
- **Every open question is answered before the yes.** A broad "you have sign-off" does not cover an
  item nobody asked about. Open questions are written into the list; no approval while one is open.
- **Standing rulings stand.** If the owner earlier said "keep all" (or protected a folder, branch or
  PR), that holds until a fresh yes names the list. Search handoffs/notes for such rulings in step 1.
  Collect the owner's keep-list before the first removal, not after.
- **Handoff and planning files are never "ephemeral".** `task_plan.md`, `findings.md`, `progress.md`,
  `next-session.md`, `AGENTS.md`, `CLAUDE.md`, session logs and receipts move to the archive with their
  folder or stay; they are never listed on their own as junk, whatever a repo rule says.
- **Prove location before acting.** Absolute paths and `git -C PATH` everywhere; `git status` in a
  folder that is not a registered worktree silently reports on the parent repo instead.
- **Never touch** the primary checkout, the `.git` dir, the home folder, folders the owner has
  marked off-limits, worktrees created by an agent harness (`.claude/worktrees`, `~/.codex/worktrees`,
  IDE workspaces) unless the owner names them, and anything another live session is using.
- **Repo-supplied names are hostile input.** Branch, remote and path names can carry shell
  metacharacters that `git check-ref-format` accepts. Quote every one as a single argument (or use an
  argv API), never build a command string from them, and refuse a branch or remote row whose name
  falls outside `[A-Za-z0-9._/@+-]` (reference.md sections 1 and 9, check 24).
- **Unknown is not removable.** Unknown PR state, missing reflog, unreadable folder, unresolved link
  target: the item is PROTECTED until proven otherwise.
- **Read-only first.** Inspection runs with `GIT_OPTIONAL_LOCKS=0`, no fetch, no checkout, no stash, no
  `worktree prune` (only `prune --dry-run -v`). Hash every index file before and after.
- **Bulk goes in `scratch/`.** Anything you create that holds databases or copied inputs goes under
  `<run folder>/scratch/`; evidence (receipts, logs, hashes, JSON) stays outside it. Removing
  `scratch/` still follows the deletion rule.
- **Commit, push, close PRs, delete remote branches only when the owner asks** - each one.
- **Archives never go in Temp** or inside any removal scope - including inside another row of the
  same list. Prefer another drive when one is full and note when the "copy" is on the same disk.
- **Sequential, loud, fail-closed.** One target at a time, no parallel deletes, no `2>/dev/null` or
  `exit 0` swallowing errors. A drift, lock or failure stops that row and goes back to the owner.
- **Disclose immediately** anything deleted that was not meant to be, partial or surprising - even
  if the owner has not asked.

## Step 1 - Catalog and inspect (read-only; full inspection is a gate)

Create the evidence folder (reference.md section 2) outside every possible removal scope and outside
Temp, and **outside the repo or git-ignored** (`git check-ignore -v` proves it): archives and copies
in it may hold secrets and must never be swept into a commit. Then establish, writing each result to
the evidence folder:

- **Index baseline**: sha256 of every worktree's index file, before anything else and again after the
  last inventory command (reference 3). A change means something else is writing: stop and find it.
- **Worktrees**: every registered one from `git worktree list --porcelain`, the first marked PRIMARY;
  head, branch, tracked / untracked / ignored counts, relation to target (in target, ahead, behind,
  own delta vs merge-base), locked, prunable. Also every folder that looks like a worktree but is not
  registered (reference 3, `worktrees.tsv`).
- **Branches**: local and remote, with `same_name_on_remote` (`same` / `differs` / `LOCAL-ONLY`),
  relation to target, where each is checked out (`branches.tsv`).
- **Stashes and dangling commits** (`git fsck --unreachable --no-reflogs`): at-risk work, never noise.
- **Open PRs**, fail-closed: `gh pr list --repo OWNER/NAME` with OWNER/NAME resolved from each remote's
  URL (never gh's guess from the folder), for **every remote** that has branch rows. A failed,
  malformed, timed-out or possibly truncated query writes `prs.FAILED.txt` and no `prs.tsv`, and every
  branch row stays blocked until a query succeeds. Each row records `queried_at`; the query is
  repeated if older than **15 minutes** before any branch or remote-branch row is acted on, and a
  stale or changed answer refuses the row (reference 3, 9 checks 22-23, 26). A remote that is a fork is
  also queried against its parent / source repository (that is where fork PRs live), looked up with
  `gh api`; a fork whose upstream cannot be resolved is `PR-STATE-UNKNOWN` and its rows are refused.
  The URL is parsed with one strict anchored pattern (reference 3), the same in bash and PowerShell;
  a host that is not github.com is used only when the owner names it in an `# ANSWERED:` line.
  Record every PR's `base`
  as well as its `head`: a branch that is the base of an open PR cannot be deleted without closing
  the PRs stacked on it. If a fast-forward is on the table, mark each PR whose head would become an
  ancestor of the new tip.
- **Every folder that may be cleaned** (output, run, evidence, scratch, build caches): scanned without
  following links - kind per file, keep-set, hardlink-aware freed size, duplicates, and **every
  reparse point** with whether its target is inside the folder (reference 4). A link pointing outside
  or to an unknown target blocks that folder until the owner resolves it.
- `INVENTORY.md` with the counts; the counts you report must match it.

Do not decide from root names, folder names, PR titles, "pushed to origin" or markdown status notes;
those are leads. Open large unknown data and sample it. Untracked and ignored files are not in git
history - a missing uncommitted plan file is gone for good - so they are part of the catalog.

Also catalog, by reading:
- **Custody items**: existing bundles, zips, backups, everything under the `refs/archive/` prefix (nested refs included; a `*` pattern does not cross `/`), other people's folders. Kept.
- **Handoff references**: search handoff/next-session/memory/notes files for every path you might
  move or remove; record them so they can be repointed in step 7.
- **Owner rulings and protections** (see hard rules); write them into the protect list.
- **Live use**: open editors, running dev servers, terminals whose cwd is in a worktree, other agent
  sessions. On Windows a folder in use fails mid-delete and leaves a half tree - check first
  (`handle.exe -nobanner PATH` if available, or ask).

**Gate**: the inventory covers every worktree, branch, stash, dangling commit, PR and candidate
folder; the index hashes did not change; the scan of every candidate folder is complete. Show the
owner the inventory summary before any plan.

## Step 2 - Verdicts with evidence

One verdict per item, each with an evidence file path:

| verdict | meaning | deletable? |
|---|---|---|
| KEEP | live work, owner wants it | no |
| PROTECTED | primary, harness-owned, off-limits, unknown state, open PR head | no |
| CUSTODY | an existing backup/bundle/archive | no |
| OUT-OF-SCOPE | not part of this cleanup | no |
| SALVAGE | has unique commits/lines worth landing; cherry-pick first | no (until salvaged + re-proven) |
| ABSORBED | everything in it is already in the target, proven | yes |
| SUPERSEDED | replaced by a newer variant; diff to the newer one recorded | yes, after archive |
| EMPTY | no content, no unique commits | yes |
| REGENERABLE | build cache / derived output that can be rebuilt | yes |
| ARCHIVED | copied/zipped with verified hashes; the copy is the record | yes |

**ABSORBED needs the full proof in reference.md section 5**, never ancestry alone:
- history: ancestry, or `git merge-tree --write-tree` giving the target's own tree, or `git cherry`
  showing every patch already applied;
- content: every line the item adds exists in the target or a named other source, counted (a
  duplicated line needs as many copies); every file it deletes is absent from some source; binaries
  are byte-identical somewhere; a new file in no source is an orphan even when empty; a new file mode
  (exec bit, symlink) in no source is an orphan;
- for a worktree: the staged side and the working side are judged separately (a change that exists
  only in the index counts), renames are judged on both paths, CRLF-only differences are not changes,
  a submodule or nested repo blocks the verdict, and ignored files are judged in step 5.

Write the per-file table, the orphan lines and the JSON verdict (reference 5.4). Anything short of a
clean proof is `NOT-PROVEN` with the reasons. Know the proof's limits (reference 16): reordered lines,
moved content and submodules need a manual look.

Branch and PR review rules:
- **Judge a branch by its own delta vs its merge-base**, not by `diff target..branch`. A branch based
  on an old main looks like it deletes thousands of lines; its real change may be +71/-3.
- **Look for parallel variants** of the same change (same subject, overlapping files) in other
  branches/worktrees. Pick one survivor; the others are SUPERSEDED with the diff recorded.
- **"Docs only" needs a per-file check.** Read the file list; generated or copied command lists must be
  regenerated from current files, not trusted.
- **Stashes and dangling commits are at-risk work.** Preserve them (step 4) before any prune.
- Use the branch reflog to tell "never committed" from "merged"; no reflog means unknown.

## Step 3 - Merge plan and landing strategy

Write `MERGE-PLAN.md` from `templates/MERGE-PLAN.md`: inventory summary, verdict table, salvage list,
the strategy chosen, phase list with expected counts and sizes, gotchas checked (reference 13), open
owner questions (also in `owner-decisions.md`).

Choose the landing strategy explicitly:

| strategy | use when | watch out |
|---|---|---|
| **Integration branch + one PR** | many salvage items, any doubt | slower; one review covers all; held PRs stay open |
| **Cherry-pick salvage onto target** (`-x`) | few unique commits on dead branches | keep `-x` for provenance; re-prove absorption after |
| **Fast-forward target to a tip** | the tip already contains everything, reviewed | auto-marks MERGED every open PR whose head becomes an ancestor; skips their review |
| **Retarget held PRs** | stacked PRs whose base will go away | deleting a base branch auto-closes its stacked PRs. Retarget first (owner's words, then re-query the PR inventory and rebuild the list); a row whose NAME is the base of any open PR is refused (`STACKED-PR-BASE`, check 26) unless the owner named each stacked PR number. Prefer retarget over rebase |

Gotchas to check and tick: pushes may trigger CI (is CI billing-dead? a red X with `steps: []` is not
a test failure); known-red tests land as a recorded todo, not a silent skip; re-fetch and confirm the
remote head right before pushing; secret-scan (e.g. `gitleaks`) the outgoing range; never `--admin`,
`--no-verify`, `checkout --theirs/--ours` wholesale, or `reset --hard` to "resolve" anything.

**Gate**: present the plan and the strategy choice to the owner. Do not start phase 1 without their
go-ahead.

## Step 4 - Preserve (phase 0, nothing removed)

Establish, per reference.md section 6:
- **Archive refs**, create-only (`git update-ref REF SHA <zero oid>`, zero oid sized to the repo's
  object format) under one dated `refs/archive/YYYYMMDD` namespace, for every worktree HEAD (missing
  and prunable included), every local branch that is LOCAL-ONLY or not in target, every stash, every
  dangling commit, and remote branches if the owner asks. Show the planned refs before creating them.
- **Two snapshot commits per dirty non-primary worktree**: files on disk (via a fresh temporary index)
  and exactly what is staged (via a copy of the real index). The worktree, its real index and HEAD
  are never touched.
- **A bundle** of the namespace, made only after every ref was created, verified with
  `git bundle verify`, never overwriting, never in Temp, sha256 recorded.

Phase 0 is COMPLETE only when every planned ref is CREATED, no object is missing and the bundle
verified. A branch can be listed for deletion in step 5 only when another local ref holds its sha.

**Ignored files are not in any snapshot or bundle**, and `git worktree remove` deletes them silently
even without `--force`. List each worktree's ignored files and archive anything not regenerable
before the worktree is listed.

**Folders**: copy the keep-set, or zip the whole folder, verified per reference 7 - never overwriting,
never in Temp, never overlapping the source (links resolved), hashing both sides of every file,
treating a destination link back into the source as a failure, writing a manifest and a receipt with
the scope (`keep-set` or `full`) and verdict VERIFIED or FAILED. A full zip of a folder that holds
links is `LINKS-NOT-STORED`, never VERIFIED, because a zip cannot restore them. A VERIFIED receipt
whose source is exactly the folder is the evidence an ARCHIVED row needs. Only the owner can waive hashing (for
example re-downloadable model files); record their words.

**Secrets**: the keep-set takes `.env*` files and extension-less files, so a copy or zip can carry
credentials and keys. List them to the owner by name and size (never print contents) before copying,
keep the archive somewhere at least as restricted as the source and never synced or pushed, and let the
owner decide archive, move to their secret store, or keep the folder (reference 7). Excluded secrets
mean the folder is not ARCHIVED.

If preservation means **pushing** archive refs or backup branches: check the remote's visibility
(never to a public repo without the owner's words), exclude ignored files, secret-scan the range, and
push create-only (no force). A backup push once leaked full working state to public repos.

Temporary index files made for the snapshots stay in the evidence `scratch\`; the receipt lists their
full paths and size as removable, and they are deleted only under an approved full-path list.

Phase 0 ends with a receipt (`templates/phase-receipt.md`).

## Step 5 - Reviewed list, owner sign-off, delete (one phase at a time)

Phases 0-6 (the same numbering as `MERGE-PLAN.md` and reference.md), each its own list, its own yes
and its own receipt:
0. **Preserve** (step 4) - nothing removed; archive refs, bundle, snapshots, verified copies and zips.
1. **Zero-risk** - EMPTY and REGENERABLE (build caches, scratch bulk; `keep_bytes=0` and no source or
   evidence files, check 15), ABSORBED worktrees with nothing ignored.
2. **Archive-then-remove** - ARCHIVED folders and worktrees whose copy/zip/snapshot verified.
3. **Salvage** - cherry-pick `-x`, re-prove, then the source joins a later list.
4. **Landing** (step 6) - push or PR per the plan; not a deletion list.
5. **Held work** - PRs retargeted (before any base branch is listed), owner decides per item.
6. **Debris** - merged local branches, then remote branches (remote only with explicit owner words,
   from a PR inventory queried within 15 minutes).

Make each phase the largest coherent batch the evidence supports - owners generally prefer one big
reviewed pass over many small ones. Split only on a real boundary (dependency, freshness of evidence,
different risk). Persist the ledger and the unfinished steps at every phase boundary; context resets
lose state.

For each phase, in this order:

1. **Candidates** (`templates/candidates.tsv`): `path, kind, verdict, evidence` per row. Kinds are
   `dir, file, worktree, branch, remote-branch`; only ABSORBED, SUPERSEDED, EMPTY, REGENERABLE and
   ARCHIVED rows may be candidates.
2. **Check every row** against the full checklist in reference.md section 9 - literal path, protected
   paths, no overlap between rows, no preserved artifact inside any row of the list, links, mounts,
   nested repos and worktrees, handoff files, busy or ignored-holding worktrees, **an archive ref
   holding each worktree's current HEAD** (detached included, check 20), PR heads **and PR bases**
   (a branch that is the base of any open PR is refused, check 26), a fresh PR inventory (check 23),
   checked-out branches (even in a worktree of the same list), another ref holding the sha, a valid
   full non-zero oid for every pin (check 30), REGENERABLE rows with `keep_bytes=0`, ARCHIVED and
   SUPERSEDED dir and file rows re-verified against the folder as it is now (checks 32-34).
   A row that fails any check goes to the refused file with its reason; never quietly drop it.
3. **Fingerprint every row** with the recipes in reference.md section 8 (folder entries with size,
   mtime and mode; worktree HEAD, dirty / ignored counts and index digest; file hash; branch sha).
   Only ABSORBED rows have an absorption JSON; for the others "the fingerprint matches" means: the
   superseded record carries it (SUPERSEDED, plus an archive proof for dir and file rows), the list
   fingerprint itself shows an item with no entry of any kind (EMPTY), the scan totals equal it
   (REGENERABLE: `summary.json` for a whole scanned folder, the `files.tsv` prefix sum for a sub-folder), or the
   archive checks 32-34 re-hash the folder (ARCHIVED) - reference 9, check 3. Declare each path row's `delete_form`
   (`plain` or `extended`, reference 15) now; it cannot change after the yes.
4. **Write the list** (`templates/reviewed-list.tsv`, reference 10.1): the NOT APPROVED banner, the
   settings, every answered and open question, then the rows (columns include `keep_bytes` and
   `delete_form`). Compute its sha256. From here, any
   change to the list, the protect list or the PR inventory means rebuilding from step 1 of this list.
5. **Show the owner** every row (with `bytes`, `keep_bytes`, `delete_form` and, for a branch row, any
   stacked PR numbers the owner accepted), the refused rows with reasons, then
   `COUNT N  TOTAL X  LIST sha256 H`, and ask for exactly `Yes, all N`. No sample, no summary in
   place of rows.
6. **Record the approval** (`templates/approval.json`, reference 10.4) only for a reply of the form
   `Yes, all N` with N the row count and no open question left. "yes", "go ahead", "No, keep all N",
   "yes all N except X" are not approvals: an exception goes back into the candidates, then a new
   list, a new show and a new yes.
7. **Dry run**: re-check and re-fingerprint every row and write the dry-run file with the exact
   command per row (reference 11.1). Read it; anything not `WOULD-RUN` goes back to the owner.
8. **Delete** (reference 11.2-11.4): confirm the approval is valid, mark it used before the first row,
   record free space, set the working directory outside every row; then one row at a time in the
   fixed order (worktrees, dirs, files, local branches, remote branches): re-check, re-fingerprint,
   run exactly the command for that kind with the literal path (`git worktree remove`, a recursive
   remove that never follows links in the row's declared `delete_form`, `update-ref -d` pinned to the
   reviewed sha, `push --force-with-lease` pinned to the reviewed sha), confirm it is gone, log it,
   append to the history. **Test the pin immediately before the command**: the reviewed sha must be a
   full 40- or 64-hex object id of the repo's format, not all zeros and not empty (check 30). Do not
   rely on how git reacts to a bad value: whether an empty or zero old value is rejected or treated as
   "no check" depends on the git version, and Windows PowerShell 5.1 silently drops an empty argument,
   which shifts the next argument into its place.

Anything `REFUSED`, `SKIP-CHANGED` or `STILL-PRESENT` goes back to the owner; it is never retried
with force, a wider target or another command. That includes a long-path failure (`FAILED-LONG-PATH`):
no `\\?\` retry on the day, the form was declared before the yes. **After a partial delete** (a folder
half removed) nothing more is run on it: record what remains, re-scan, and put it in a new list with
a new show and a new yes (reference 11.3). Rows still to do go into a new list, with a new show and a
new yes.

## Step 6 - Landing and merge guidelines

- Land onto an integration branch or the target exactly as the plan says; one commit series per salvage
  source, `cherry-pick -x`, conflicts resolved by reading both sides (never wholesale ours/theirs).
- Before pushing: `git fetch`, confirm the remote head is the one the plan assumed, secret-scan the range,
  run the project's own quick gate (not the slow release build unless the owner says so).
- Pushing a branch may start CI; say so in advance. Known failures are recorded, not hidden.
- Open PRs whose heads will become ancestors of the target: decide with the owner whether to merge them
  through review first, retarget them, or accept the auto-MERGED state - never discover it afterwards.
- Retarget stacked PRs before deleting their base branch. This is a row check, not a reminder: a
  branch or remote-branch row whose NAME is the `base` of any open PR is refused (`STACKED-PR-BASE`,
  reference 9 check 26) until the PRs were retargeted (owner's words), the PR inventory re-queried and
  the list rebuilt, or the owner named each stacked PR number in an `# ANSWERED:` line.
- Commit, push, PR, close and remote-delete only on the owner's words for that action.

## Step 7 - Receipts and reporting

Per phase write a receipt (`templates/phase-receipt.md`, reference 12): list path + sha256, approval
quote, per-row exit and result, count gone vs listed, bytes freed versus observed free space, scratch
folders left (path + size, removable only via a new list), archive/bundle paths with hashes. Then
repoint handoff, memory and notes references from removed paths to the archive paths. Report plainly:
what is done and verified, what is done but unverified, what was skipped and why, what is unknown.
Never "cleaned up everything".

## Excuses agents give, and the rule that blocks them

| the excuse | the rule |
|---|---|
| "It's merged - ancestry says so." | Absorption is proven three ways plus content; dirty and ignored files are not in ancestry. |
| "The diff shows it deletes 1,400 lines, it's stale." | Judge by the branch's own delta vs its merge-base. |
| "These are just temp/cache folders." | Kind and keep-set come from the scan, links checked, then the list. |
| "I showed the first 10; the rest are the same." | Every row, the count, the total. Approval names the count. |
| "The owner said yes earlier." | A yes covers one list's sha256, within its expiry. New list, new yes. |
| "The owner said keep all, but these are obviously junk." | Standing rulings stand until a fresh yes names the list. |
| "`git worktree remove` is safe, it refuses dirty trees." | It silently deletes ignored files. Scan and archive them first. |
| "I stashed it, so it is backed up." | A stash is at-risk work. Preserve it as an archive ref and bundle. |
| "The hook blocked it; I'll write it another way." | Enumerate. Never route around the deletion hook. |
| "It failed half way; I'll add --force / retry." | Report SKIP-CHANGED / STILL-PRESENT to the owner. |
| "Prune/fetch --prune is housekeeping." | Prune is a deletion. `--dry-run` only, or list it. |
| "No reflog / PR state unknown, so probably dead." | Unknown is PROTECTED. |
| "The fast-forward is just faster." | It auto-marks open PRs MERGED and skips their review. Decide it with the owner. |
| "Copying would take too long; the zip is fine." | Only a verified copy or zip (hash per file) makes a folder ARCHIVED. |
| "The zip sits in the next folder on the list; it's fine." | No archive inside any row of the same list. |
| "Only the exec bit changed; the fingerprint still matches." | The fingerprint includes each entry's mode; a chmod is a change. |
| "These plan/progress files are ephemeral per the repo rules." | Handoff and planning files are never junk on their own. |
| "The owner gave sign-off; the open question can wait." | Open questions block approval. |
| "The markdown says it was merged." | Notes are leads; prove it in git. |
| "Owner asked for another round, so I can delete the new list." | A new round authorises analysis; deletion needs that list's yes. |
| "I couldn't run that check, so I'll assume it passes." | A check you could not perform has failed. |
| "The branch has no open PR of its own, so deleting it is safe." | Check the PRs whose `base` is it as well; deleting it closes them (check 26). |
| "The PR list was fine an hour ago." | Re-query within 15 minutes before any remote delete; stale is refused. |
| "The sha variable is set, git will complain if not." | Test it as a full non-zero oid just before the command; an empty value can vanish or mean "no check". |
| "Long path failed; I'll retry with `\\?\`." | The form is declared before the yes. A failure is a SKIP; no retry. |

## Massive subagent & multi-machine sprawl (100+ GB recovery)

When parallel coding agents or subagents have generated tens to hundreds of gigabytes of nested clones, orphaned worktrees, duplicate git bundles, test artifacts, and mock data corpora across one or more machines, apply these additional controls without relaxing any hard rule above:

1. **Shard the read-only inventory by host and volume:** Assign one read-only inspector per host, drive, or sprawl root (e.g., primary checkout, worktree tree, bundle cache, scratch/test-output folders). Record every path's disk footprint, git root status (registered worktree vs. nested independent clone vs. plain folder), and index SHA-256 baseline before and after inspection.
2. **Separate generated bulk from unique code:** Explicitly classify high-volume generated debris — `node_modules/`, `.venv/`, `target/`, `dist/`, `.pytest_cache/`, `coverage/`, `test-results/`, synthetic mock datasets, and duplicate tarballs/bundles — as `REGENERABLE` or `ABSORBED` only after proving zero unique untracked handoffs, specs, or source patches live inside them.
3. **Verify bundles and tarballs before removal:** For every `.bundle`, `.tar.*`, or `.zip` archive, verify integrity (`git bundle verify`) and prove every ref or member is already present on `main` or in a verified custody archive before listing it for removal.
4. **Phase space recovery from safest/largest to riskiest:**
   - **Phase A (Fastest GB recovery):** Proven `REGENERABLE` caches/build outputs and proven `ABSORBED` duplicate worktrees/bundles.
   - **Phase B:** `SUPERSEDED` scratch runs, mock-data corpora, and archived test artifacts.
   - **Phase C:** `ARCHIVED` historical branches/trees after verified external custody copy.
5. **Reversible quarantine & disk-reclaimed receipt:** Whenever space allows, move approved candidates into a reversible quarantine directory outside all scan roots first, or execute the exact owner-approved literal-path list ("Yes, all N") and report exact before/after free disk space (`df -h` / volume free GB) alongside the deletion receipt.
