# Merge plan, dry run, rehearsal, proof, landing

Nothing is called safe to merge until it has been merged somewhere disposable and tested there. This
is the merge stage of the workflow in `SKILL.md` and can also be run alone.

## Non-negotiables

1. **One approval per merge**, in the owner's words, naming the PR or branch (`Yes, merge 1030`).
   "Do all", "proceed" and an approved plan do not cover a merge. Pushes, PR creation, comments and
   closes are each outward-facing and each need their own words; the one exception is a closing
   comment shown with the verdict, which `Yes, close <n>` covers.
2. **Rehearse before asking.** The request to merge carries the dry-run result, the rehearsal gate
   result at an exact sha, the baseline comparison and the review result.
3. **A gate that did not run is not a pass.** Timed out, skipped, "build tool busy", exit 0 with no
   test counts: all are *not run*. The merge waits, or the owner overrides in words and a `DEBT` row
   is written in the same step. Where the repo has its own written merge contract (a required local
   gate, a required independent review, required PR declarations), that contract is part of the bar
   and an override here does not waive it: the merge waits until the contract is met.
4. **Evidence weight is the owner's call.** Ask once, in the charter, what hosted CI counts for. Where
   the owner says it is not a gate, local proof plus independent review decide and a green or red CI
   run changes nothing.
5. **History is not rewritten.** No rebase, no force-push, no amend of pushed commits. A stale branch
   is updated by merging the freshly fetched target into it.
6. **Never `--delete-branch`.** Branches stay after merge and after close; removal is a separate
   list under `stages/4-owner-gated-cleanup.md`.
7. **The primary checkout is not the workbench.** All rehearsal happens in worktrees under the
   campaign's `scratch\`. Helpers write only inside the worktree they were given, by full path.

## 1. The plan

Write `MERGE-PLAN.md` (template in `templates/`). Inputs: the `UNIQUE-WANTED` rows of the catalogue
and the `PRIOR-WORK.tsv` answers for each.

For every candidate record: full ref, full sha, base, files changed, what it claims to do, prior-work
findings, and its verdict so far.

**Overlap and order.** Build the file-overlap table (which candidates touch the same files) and run a
trial merge of every pair that overlaps. Order so that: dependencies land first; small and
independent before large; the candidate other branches must be refreshed onto lands early. For
stacked PRs, test both shapes - landing them in sequence and combining them - and recommend from the
result. State the order and the reason for each position.

**Revisions.** Once the owner has seen the plan, it is not changed silently. A reorder, a candidate
added, dropped or parked, a moved target or a repeated rehearsal gets a row in the plan's Revisions
table before it is acted on: what changed, why, and which dry runs, gates, reviews and approvals are
now stale. A dropped or parked candidate also gets its ledger row in the same step. An approval given
for an earlier revision does not carry to a candidate whose sha, base or position changed.

## 2. Dry run

For each candidate against the current target:

```
git merge-tree --write-tree --name-only --no-messages <target sha> <tip sha>
```

Exit 0 is a clean merge and prints the result tree; exit 1 lists conflicted paths; any higher exit is
an error and the run does not count. Append one row per
run to `merge-dryrun.tsv`: time, target sha, tip sha, exit, result tree, conflicted paths.

- **Squash merges give phantom conflicts.** If an earlier part of the branch landed by squash, git
  still uses the old fork point as the base, so lines that were already squashed in count as changed
  on both sides (76 conflicts reported once, 23 real). Re-measure with
  `--merge-base=<the branch commit that was squashed>` (needs Git 2.40; use that branch commit, not
  the squash commit on the target and not its parent). That run is a **forecast** of what is truly in dispute: the real merge still
  uses the old base and will still stop on the phantom ones. Clear them by merging the target into the
  branch in rehearsal, resolving each phantom to the target's side only after confirming the two sides
  are the same change, and report both numbers.
- **Dry-run in plan order too.** After candidate 1, candidate 2 meets a different target. Chain the
  rehearsals (step 3) to forecast this; redo the dry run for the next candidate after every real merge.
- Dry runs write objects into the object store. Log it or isolate it (see `stages/1-inventory-and-proof.md`).

## 3. Rehearsal

```
git -C "<repo>" worktree add --detach "<campaign>\scratch\rehearse-<n>" <target sha>
git -C "<campaign>\scratch\rehearse-<n>" merge --no-ff --no-edit <tip sha>
```

Setup before any gate, or the first failures will be about the worktree and not the code: install
dependencies from the lockfile, initialise submodules, build, seed any caches the tests need, and copy
no secrets in.

Then run **the project's own local gate** (the command its contributors run before a PR), and record
the exact command, the sha, the start and end time, the exit code and the pass / fail / skip counts.
If the project has no such command, say so and take the owner's words on what stands in for it; do not
pick a subset yourself. Hooks are not skipped (`--no-verify`) without the owner's words for that PR.

A rehearsal worktree that holds a conflict resolution or any other commit made there is not plain
bulk: that commit gets an archive ref and a ledger row, and the worktree is listed as removable only
when it passes the worktree row in `stages/4-owner-gated-cleanup.md` (the commit on a pushed ref or
in a PR). A merge commit that had no conflicts, recorded with both parent shas and its tree sha, can
be made again from those and is bulk.

**Baseline comparison.** Run the same gate on the untouched target in a second worktree. Classify
every failure: fails on target too (pre-existing - log it as a ledger row, do not wave it through as
"known"), fails only on the branch, fails only after the merge. Only the first class may be set
aside, and it is still written down.

Gate hygiene, each learned from a false result:

- One heavy build at a time. Do not start a second compiler run while one is going.
- Nothing IO-heavy (hashing, cataloguing, big copies) beside a gate; it causes timeouts that look like
  failures.
- Worktrees must not share a build cache, or one worktree's stale output passes another's tests. Use a
  separate output folder per worktree or force a rebuild, and say which.
- Clear stale build output before a typecheck; old generated files give false errors.
- The judge runs the gate, in a worktree the judge set up. A result from a helper's worktree is a
  claim until re-run.
- Test databases, copied inputs and installs stay under `scratch\`. Evidence (logs, counts, hashes)
  goes outside it.

**Conflicts.** A conflict resolution is new code written by the agent. It is shown to the owner in
the plan, it is reviewed like any other change, and the gate runs on the resolved tree. Never resolve
by taking one side wholesale without reading both.

A resolution made in rehearsal does not reach the host by itself. Before the PR can merge there, the
resolution commit has to be on the PR's head branch: that is a push (`Yes, push <branch>`), it gives
the PR a new head sha, and the gate, the review and the merge approval are then for that new sha.

Record the rehearsed result tree: `git rev-parse HEAD^{tree}` in the rehearsal worktree.

## 4. Proof by code

Passing tests show the tests pass. Before recommending a merge, also establish:

- **New tests can fail.** Run each new test against the old code (or break the new code in one place)
  and watch it fail. A test never seen failing proves nothing. Record "broke X, N tests failed".
- **Tests exercise the real thing.** Note where a test double stands in for the real system; a double
  has hidden real bugs. Say what was only tested against a double.
- **Claims audit.** Take the PR description line by line. For each statement find the code or the run
  that makes it true and mark it *proven*, *not proven* or *false*. Draft the corrected description,
  show it, and edit the PR on the owner's words before merge.
  Claims copied from another PR are re-checked, not inherited.
- **Independent review at the exact sha.** A reviewer that did not write the change, with an
  adversarial brief, reading the diff and not the summary. If the same AI system must review its own work
  (spend limit, missing tools), say so in the request to merge.
- **Fix commits re-open the proof.** Any commit after the last gate or the last review means the gate
  and the review are for an older sha. Re-run both, or log it as `UNVERIFIED`.
- **Wired, not just present.** Confirm the new code is reached from production paths.
- **No closing keywords** (`closes/fixes/resolves #N`) in a title, body or commit unless closing N is
  approved.

## 5. The request to merge

One table row per candidate: PR, exact head sha, dry-run result, rehearsal gate (command, counts, sha),
baseline classification, new-tests-seen-failing, claims audit result, reviewer verdict, prior-work
findings, what was **not** verified, recommendation. Then ask for that one merge.

If the owner merges below the normal bar by override, write the `DEBT` row and each known weakness as
a `WEAKNESS` row before running the merge command. If the repo has its own merge contract, the
request to merge also carries what that contract asks for, and it is not open to override (rule 3).

## 6. Landing, one at a time

```
git -c fetch.prune=false fetch --no-prune origin
gh pr view <n> --repo OWNER/NAME --json headRefOid,baseRefName,mergeable,state   # head must equal the approved sha
gh pr merge <n> --repo OWNER/NAME --squash --match-head-commit <approved sha>
```

Write exactly one method flag: `--squash` or `--merge`, whichever the repo already uses. Never
`--auto`, `--admin` or `--delete-branch`. If the head moved since approval, stop: the approval was for
another sha. Check that every sha going into a command is a full object id before use. On a host with
no equivalent of `--match-head-commit`, re-read the head immediately before merging and say that the
check was not atomic.

Immediately before every merge, read whether the repo deletes branches on merge
(`gh api repos/OWNER/NAME --jq .delete_branch_on_merge`). An answer of `null`, an error or a missing
field is *unknown* and is treated as on. If it is on, **no merge runs** until the setting is off
and a fresh read shows it off. Turning it off is a settings change: the owner does it, or approves
it in words. There is no other way forward: a branch cannot pass the removal checks in
`stages/4-owner-gated-cleanup.md` while it is the head of an open PR, so no approval phrase makes a
host-side deletion acceptable, and a `Yes, merge <n>` never covers a branch deletion. After the
campaign the owner may turn the setting back on.

After each merge:

1. Fetch (the no-prune form above), and record old and new target sha. Confirm the merged branch
   still exists on the remote. A branch that is gone is reported at once, with the ref or bundle
   that still holds its tip.
2. **Tree check**: the merged target's tree equals the rehearsed tree (`git rev-parse <new target>^{tree}`).
   If not, find out why before going on.
3. **Run the gate on the merged target.** Per-PR gates do not prove the sum. At minimum run it after
   the last merge of a batch; a campaign that never ran the whole suite on merged main had nothing to
   stand on.
4. Refresh the next candidate (merge the new target into it, in rehearsal), redo its dry run and its
   gate. Its earlier results were against a target that no longer exists.
5. Append to the campaign log; update the plan row.

A deploy, a live database migration or a service restart is its own step with its own approval, never
part of "merge". Probes of a live database run read-only. If a deploy follows a merge, check the live
result (the served file, the running version). A deploy to the wrong directory was caught only this
way.

## 7. After the last merge

- Full gate on the final target, result recorded with sha.
- **Rescue audit**: walk every PR closed during this campaign, every source named in a ledger row, every `RE-IMPLEMENT` / `RESTAGE` / `POST-MERGE` ledger row
  and every catalogue row that was not merged, and confirm each is merged, logged with a live
  location, or discarded with the owner's words. Do this before any final step that is hard to undo
  (moving the live checkout, executing removal lists). An owner asking "have we done all the rescues?"
  once found four that were missed.
- List every rehearsal worktree under `scratch\` with path and size in the receipt as removable. They
  are removed only through `stages/4-owner-gated-cleanup.md`.

## Done means

Each planned candidate is merged with a recorded gate at its exact sha, or is in the ledger with the
reason; the merged target passed the gate after the final merge; every override has a `DEBT` row;
every claim in every merged PR description was audited; and the report says plainly what was not run.
