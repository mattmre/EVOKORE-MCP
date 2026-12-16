# Record layouts

## LOG.md

Append-only, one row per action, written when the action finishes. Rows are never edited; a wrong
row is corrected by a later row that names it.

| # | time (UTC) | phase | action (exact command, or what was read) | target (full ref / sha / path) | result (exit, counts, new sha) | evidence path | approval # |
|---|---|---|---|---|---|---|---|

Every write to the repo, the host or the disk has a row. That includes, and is not limited to: fetch,
archive ref, bundle, dry run, worktree add, commit in a campaign worktree, push, merge, close,
comment, PR edit, settings change, removal. `approval #` is the `APPROVALS.md` row the action used;
`-` for a read; `none needed` for a local write the Approvals table in `SKILL.md` allows on starting the campaign
(logged fetch, archive ref, bundle, dry run, rehearsal worktree and the commits inside it). Helper reports are logged as `unverified`
until checked.

## SOURCE-OF-TRUTH.md

The current state, rewritten (not appended) after every merge, ruling, approval, plan revision and
executed removal, and before any pause. It is what a resuming agent reads first, so it holds no history; history is in `LOG.md`.

- Written: time, and the last `LOG.md` row number it reflects
- Phase and step now:
- Target: branch, full sha, when fetched
- Charter: path; removal phrase; repo merge contract; branch-delete-on-merge setting and when read
- Merge plan: batch, revision, candidates landed / next / waiting; evidence the last revision made stale
- Rehearsal worktrees: full path, branch, any resolution commit not yet pushed
- Waiting on the owner: each open decision or approval request, with its file
- Approvals live and unused: `APPROVALS.md` row numbers (each still to be re-asked after a reset)
- Ledger: open rows by kind; rows whose location was not verified today
- Removal lists: file, sha256, state (drafted / shown / approved / executed)
- Not verified:
- Next action:

## Decision round (`decision-round-<n>.md`)

At most five items. An item with no analysis is not ready.

| # | item (plain name) | what it is | analysis (what was read and run; evidence path) | options and consequences | recommendation | not verified |
|---|---|---|---|---|---|---|

Rulings go to `OWNER-DECISIONS.md`:

| date | round / item | owner's exact words | what it authorises | what it does not |
|---|---|---|---|---|

## APPROVALS.md

| # | time | owner's exact words | covers (PR + sha, list file + sha256 + rows, branch) | used at | result |
|---|---|---|---|---|---|

One use each. A changed list, a moved sha or a context reset needs a new row.

## RESCUE-LEDGER.md

Append-only. Kinds: RE-IMPLEMENT, RESTAGE, RESCUED, PARKED, POST-MERGE, DEBT, WEAKNESS, UNVERIFIED.

```
### L-<nnn>  <KIND>  <date>
What:            one plain sentence
Source:          full ref + full sha, or full path
Lives now at:    pushed ref | archive ref + bundle path | draft PR # | patch file + sha256
Why not now:     reason; owner's words if they ruled
Next action:     and what done looks like
Status:          OPEN | DONE in <commit/PR> | DROPPED - "<owner's words>"
Location last verified:  <date> by <command>
```

## Close verdict (`close-<n>.md`) - shown to the owner before any close

| piece of the PR / issue | landed in | logged as | solved elsewhere by | discarded (owner's words) |
|---|---|---|---|---|

Comment text to post (saved here verbatim). Branch stays. After the close: read the branch back from
the remote and record its sha.

## Removal receipt (`removal-receipt-<n>.md`)

- List file, sha256, rows, total bytes
- Approval: exact words, time
- Result: gone / skipped / failed counts; bytes; free space before and after, and any difference not explained
- Kept and why
- Restore source for each removed ref (which ref or bundle still holds the sha)
- Not on the list but changed (must be "none", or disclosed)

## Run receipt (any test or rehearsal run)

- Command, sha, start, end, exit, counts
- Evidence files
- Removable bulk: each `scratch\` folder, full path and size
