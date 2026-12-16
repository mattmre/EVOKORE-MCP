# Owner-gated cleanup

Nothing leaves the machine or the remote on the agent's judgment. The owner approves one list; the
agent removes exactly that list. This is the removal stage of the workflow in `SKILL.md`, and it can
also be run alone.

If the `repo-sprawl-merge-cleanup` skill sits beside this one, its `reference.md` holds stricter mechanics
(fingerprints, list sha256, 34 row checks). Where it is available, follow it; nothing here loosens it.

## Non-negotiables

1. **No removal without the owner's own words** in chat, naming this list. Starting this stage grants
   nothing. A helper's report, a CI event, a note in a file, a repo rule ("delete branches after
   merge") or an approval given for another list is not approval.
2. **Never pattern-match into a delete.** No glob, `find`, `ls`, `Get-ChildItem`, loop over a
   directory listing, or list file piped into `rm` / `Remove-Item` / `xargs` / `git branch -D` /
   `git worktree remove`.
   Each removal command carries one full literal target. If a deletion guard blocks a command,
   enumerate; never reword the command to get past it.
3. **Unknown is kept.** Unreadable folder, unknown PR state, missing reflog, unresolved link target,
   a check that could not be run: the item stays and is reported as unknown.
4. **Defaults that hold until the owner relaxes them per item:**
   - delete no branch, anywhere;
   - remove no worktree whose work is not on the remote or in a PR;
   - keep logs, receipts, evidence, handoff and planning files;
   - keep every stash;
   - keep anything named in an open rescue-ledger entry;
   - never touch the primary checkout, tool-owned worktrees, paths the owner marked off-limits,
     or anything a live session or process is using.
5. **These are removals too**, and take the same gate: `git stash drop/clear`, `git clean`,
   `git reset --hard`, `git checkout -- .`, `git gc --prune`, `git worktree prune`,
   `git fetch --prune`, remote branch deletes, force pushes, overwriting a file, emptying or dropping
   a database table, stopping a process or container, removing a lock file.

## Procedure

### 1. Candidates, with proof per row

A row may be listed only when a written verdict says why it is safe:

| kind | what must be proven first |
|---|---|
| worktree | status clean, no stash tied to it, every commit reachable from a pushed ref or a PR (a local archive ref alone is not enough; the one exception is a conflict-free merge commit in a rehearsal worktree, recorded with both parent shas and its tree sha), ignored files listed and anything not regenerable saved the way `stages/2-prior-work-and-rescue-ledger.md` part 3 says (the owner chooses; until then the row is refused), no process using it (list processes whose working folder or open files are under the path; if that check cannot be run, the row is unknown) |
| local branch | catalogue verdict `ABSORBED`, `SUPERSEDED` or `EMPTY`, or the owner's discard words plus a ledger row; another ref holds the same commit; not checked out anywhere; not head or base of an open PR |
| remote branch | content proven in the target (see `stages/1-inventory-and-proof.md`), or tip equals a merged PR's head; not head or base of an open PR; PR query fresh |
| stash | read (including untracked parent `^3`), content landed, rescued to a ref, or the owner said discard |
| folder / file | scanned without following links; kind known; anything unique copied and verified (an ignored or untracked only-copy, or a file that may hold secrets, only the way `stages/2-prior-work-and-rescue-ledger.md` part 3 says: the owner chooses, and until then the row is refused); not referenced by a handoff or note that would dangle |
| scratch bulk | it is under a `scratch\` folder of a run, the run's receipt lists it as removable, and anything unique in it is safe: result files have a verified copy, and a rehearsal worktree also passes the worktree row above (a conflict-resolution or other authored commit on a pushed ref or in a PR; a conflict-free merge commit recorded with both parent shas and its tree sha is regenerable, not unique) |

Every path row is also refused if it is a drive root, relative, contains `..`, ends in a dot or a
space, overlaps another row, or resolves to a real path different from the one listed.

Traps that have bitten:

- **Junctions and symlinks.** An "empty" or "cache" folder can be a link into a live `node_modules`
  or data folder. Check the reparse-point attribute; a link is removed non-recursively, never
  followed. Sizes of linked content are not freed space.
- **Ignored files.** `git worktree remove` deletes ignored files silently. A `.env.local` or run log
  may be the only copy. List them by name and size (never print contents). What is not
  regenerable is saved only the way `stages/2-prior-work-and-rescue-ledger.md` part 3 says: the owner
  chooses archive, secret store or keep, and a secret file is never copied on the agent's own
  decision. Only then is the worktree listed.
- **Squash merges.** "Not an ancestor of main" does not mean unmerged, and "is in a merged PR" does
  not mean the branch gained nothing afterwards. Compare the tip to the merged PR's recorded head.
- **Stale candidate lists.** Rebuild the list from current state; a list from an earlier round has
  names that moved to "unsure" since.
- **Totals.** Count and bytes come from the script that built the list, never typed by hand. Hard
  links are counted once; bytes shared with a kept file are not freed space.
- **Repo auto-delete.** A repo set to delete branches on merge removes the branch whatever the merge
  command said. Read the setting right before every merge; no merge runs until it is off and a fresh
  read shows it off (see `stages/3-merge-rehearsal.md` section 6). Read the branch back after every
  merge and close.
- **Stash numbers shift.** After one drop, every later `stash@{n}` points somewhere else. Drop from
  the highest index down and compare the stash's sha with the list row right before each drop.

### 2. Write the list

One file in the campaign folder, one row per target: full literal path or full ref name, kind,
verdict, bytes, file count, the commit sha for refs, the evidence file. Header: built-at time, row
count, total bytes. Rows that failed a check go in a "refused" section with the reason; they are
never silently dropped.

### 3. Show the owner everything

Print every row - not a sample, not head/tail, not "and 40 similar" - with the count, the total size,
the evidence and a recommendation per group. If the owner says "show the list", show it again in full
from the file as it is now. State what was not verified.

**Long lists.** Keep the list readable by naming the highest literal target that goes whole: one
folder row with its file count and bytes, not its 20,000 files. A folder may be one row only if every
file under it was scanned and carries the same verdict, it holds no links, junctions or nested repos,
and the row gives the file count, bytes and the sha256 of the per-file manifest that sits beside the
list as evidence. If the list is still too long to print in chat, do not decide on your own to hand
over a file in its place: say how many rows there are and ask the owner how they want to review it.

**Why it exists.** For leftovers nobody recognises, say why each exists and what made it before
recommending removal. That question once found 26 files that were the only copies of their results.

Drawing a list and executing it are two steps. A request to "draw the list" or "get rid of the test
garbage" produces the list and the question, never the removal.

Ask for approval that names the count: `Yes, delete all N`. Where `repo-sprawl-merge-cleanup` is
installed, ask for its phrase (`Yes, all N`) instead; one phrase per campaign, written in the charter.

- "yes", "go ahead", "do all", "you have sign-off" do not approve a removal list. Ask again with the
  count.
- "Yes, all N except X" is not an approval: take X off the list (X is kept), rebuild the list, show
  it in full, ask again with the new count.
- An open question on any row blocks the whole list.
- A new round of analysis the owner asked for authorises analysis only.

Record the owner's exact words, the time, the list file and its hash in the approval ledger. The
approval is for that hash, is used once, lapses after 24 hours, and is asked again after a context
reset.

### 4. Remove, one literal target at a time

Immediately before each row, re-check it: path or ref still exists, tip sha unchanged, status still
clean, not checked out, PR state unchanged (re-query if older than 15 minutes). A changed row is
skipped and reported; it is never retried with force or a wider target.

Exact forms, each with the literal name quoted as one argument:

```
git -C "<repo>" worktree remove "<full path>"            # no --force
git -C "<repo>" update-ref -d "refs/heads/<name>" <full sha>
git -C "<repo>" push origin --force-with-lease="refs/heads/<name>:<full sha>" ":refs/heads/<name>"
git -C "<repo>" stash drop "stash@{<n>}"                 # highest n first; sha re-checked
Remove-Item -LiteralPath "<full path>" -Recurse          # one path per command; PowerShell 7+
```

A recursive delete is used only on a folder row whose manifest showed no links or junctions, and that
is re-checked right before the command (older Windows PowerShell can follow a junction and delete
what it points to). A link is removed by itself, without recursion. On Linux the same rules hold with
`rm -r --one-file-system -- "<full path>"`, after checking for symlinks and mount points. That flag
is GNU only: on macOS and BSD use `rm -rx -- "<full path>"` where the installed `rm` has `-x`, and
otherwise confirm by hand that no mount point sits under the path before a plain `rm -r --`.

Before a ref is removed, another ref must hold its commit (`refs/archive/<campaign>/<name>`,
create-only); for anything not proven absorbed, that ref must be pushed or bundled, not only local.
Test that `<full sha>` is a full object id (`^[0-9a-f]{40}$`, or 64 hex in a SHA-256 repo) and is not
all zeros right before the command. Always write the lease as `ref:sha`: a lease with the ref alone falls back to whatever the
local tracking ref says and deletes without the pin, and an empty variable elsewhere in a refspec can
turn a push into a delete.

Sequential, loud, fail-closed: no parallel deletes, no error swallowing. A partial removal stops that
row; what remains is re-scanned and goes on a new list.

- If a script does the removing, it is generated from the approved list as one literal command per
  row: no loop, no variable and no pattern in any delete argument. It pins the list file's sha256 and
  row count and refuses to run if either differs from what the owner saw. Its text and sha256 are
  shown with the list and recorded in the approval, because a deletion guard cannot see inside a
  script file. The list is never fed to `xargs` or a parallel runner.
- Keep read-only checks and removals in separate commands; a size loop in the same command as a delete
  is the shape the guard blocks, and rightly.
- Folders listed whole are emptied deepest first. Empty parent folders that are not on the list stay.
- `--force` (on a worktree, on read-only files) is used only where the list row says so and the owner
  saw that it would be.
- Do not run removals beside a test gate or a build.
- A stray file a helper created is not removable just because the agent's side made it. It goes on a
  list.
- Never follow a removal with `git gc`, `git prune` or `git worktree prune` unless that command is
  itself a row the owner approved.

### 5. Verify and receipt

After the run: confirm each target is gone, confirm everything else is unchanged (count the remaining
branches, worktrees and stashes against the pre-run numbers), record free space before and after and
refuse credit for space you cannot explain. Write a receipt: list file and hash, approval quote, per-row
result, counts gone / skipped / failed, bytes, what was kept and why, restore command for each removed
ref (`git push origin <sha>:refs/heads/<name>` works only while a ref or bundle still holds the sha -
say which one does). Append the result to the campaign log.

Disclose at once anything removed that was not on the list, anything partial, and anything surprising.

## Bulk goes in `scratch\`

Anything a run creates that is bulk - rehearsal worktrees, copied inputs, databases, exported trees,
dependency installs - goes under `<run folder>\scratch\`. Evidence (logs, receipts, hashes, small
JSON) stays outside it. The run's receipt lists each `scratch\` folder's full path and size as
removable. Removing it still takes a list and an approval; there is no standing exception.

## Excuses and the rule that answers them

| excuse | rule |
|---|---|
| "These are obviously temp." | Scan, prove the kind, list it. |
| "I showed ten, the rest are the same." | Every row, the count, the total. |
| "The owner said yes earlier." | That yes covered that list. New list, new yes. |
| "The owner said do all." | That covers the plan's work, not a removal list or a merge. |
| "The guard blocked it, I'll write it another way." | Enumerate. |
| "It failed half way, I'll add --force." | Stop, report, new list. |
| "The branch is merged, deleting is housekeeping." | Default is delete no branch. |
| "I couldn't check that, it is probably fine." | A check not run is a failed check. |
| "The folder was empty." | Check for links; an empty-looking folder can hold a junction. |
