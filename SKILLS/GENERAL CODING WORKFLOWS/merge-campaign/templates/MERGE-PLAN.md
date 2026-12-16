# Merge plan - <repo> - batch <n>

Target: `<branch>` at `<full sha>` (fetched <time>)

Revision: `<r>` (table at the end)

## Candidates

| # | PR / ref | head sha | base | files | claims to do | prior-work findings | catalogue verdict |
|---|---|---|---|---|---|---|---|

## Overlap

| pair | shared files | trial merge result |
|---|---|---|

Stacked PRs: sequence result vs combined result, and the recommendation.

## Order and reasons

1. `<candidate>` - because …

## Per candidate (repeat)

- Dry run: exit, conflicted paths, merge base used (row in `merge-dryrun.tsv`)
- Conflict resolutions proposed (diff path), reviewed by:
- Rehearsal worktree: `<campaign>\scratch\rehearse-<n>`  result tree:
- Gate: command / sha / exit / pass-fail-skip counts / duration
- Baseline: fails on target too | only on branch | only after merge (each failure listed)
- New tests seen failing on old code: "broke X, N failed"
- Tested only against a double:
- Claims audit: proven / not proven / false, per line of the description
- Independent review: reviewer, sha, verdict, open findings
- Commits after last gate or review:
- Not verified:
- Recommendation:

## Request

`Yes, merge <n>` at `<sha>` - one per candidate.

- Repo merge contract items for this candidate (or "none"):
- Host deletes branches on merge: read as off at <time> (if on or unknown, no merge is asked for)

## After each merge

| merged | old target | new target | tree equals rehearsed | gate on merged target | next candidate refreshed |
|---|---|---|---|---|---|

## Revisions

Append-only. The plan above is edited to the current state; every change after the owner first saw
it gets a row here, written before the change is acted on.

| rev | time | what changed (order, candidate added / dropped / parked, target moved, re-rehearsal) | why | evidence now stale (which dry runs, gates, reviews, approvals) | ledger row | owner saw it |
|---|---|---|---|---|---|---|
