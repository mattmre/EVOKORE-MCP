# Prior-work validation and the rescue ledger

Two jobs that keep a merge campaign from losing work or bringing back old mistakes:

- **Validate against the past**: before anything lands or is closed, find out what the repo already
  decided about it.
- **Track the future**: everything not merged now ends in one ledger with a durable location, so it
  can be re-implemented or rescued later.

Every item in a campaign ends in exactly one of three states: **merged**, **logged** (a ledger row
naming where the content lives) or **discarded with the owner's approval**. Nothing stays
unanalysed.

Reading and writing local records needs no approval. Pushing a rescue branch, opening a PR or issue,
posting a comment and closing anything are outward-facing: each takes the owner's words for that
action, as the Approvals table in `SKILL.md` lists them (a close covers the closing comment that was
shown with its verdict).

## Part 1 - Validate against previous PRs and issues

### Pull the history, fail-closed

```
gh pr list    --repo OWNER/NAME --state all --limit 1000 --json number,title,state,isDraft,mergedAt,closedAt,headRefName,headRefOid,baseRefName,mergeCommit,body
gh issue list --repo OWNER/NAME --state all --limit 1000 --json number,title,state,stateReason,closedAt,labels,body
```

Resolve OWNER/NAME from the remote URL, never from the folder name. If the row count equals the
limit, the result is truncated: page until it is not. A failed or truncated query means every "no
prior PR" claim is unknown, and unknown is kept. Record the query time; re-query before acting on it
later.

### Seven questions per candidate

Answer each with a command and write the result to `PRIOR-WORK.tsv` (one row per candidate, one
column per question, an evidence path per answer).

1. **Did it already land under another shape?** Squash merges hide this. Compare the branch tip to
   every merged PR's `headRefOid`; if equal and that PR's base was the target (not a feature branch),
   it landed whole. If the branch moved after the merge, the
   extra commits are new work. Otherwise test content: `git merge-tree --write-tree <target> <tip>`
   exiting 0 with a tree equal to `git rev-parse <target>^{tree}` means merging it would add nothing.
2. **Was it, or its subject, reverted?** `git log --oneline --grep="^Revert" <target>` and, for a
   distinctive line the candidate adds, `git log -S"<line>" --no-textconv --no-ext-diff --oneline <target> -- <file>`.
   Work that was landed and then removed needs the reason before it is landed again.
3. **Was it closed unmerged, and why?** Read the closing comment and the review thread. Then test
   whether the reason still holds against current code and current run evidence. An old closure is a
   lead: a PR once closed as "known not to work" has later been shown working.
4. **Would it undo a later fix?** For each file the candidate touches, read
   `git log --oneline <merge-base>..<target> -- <file>`. A candidate based on an old base can silently
   restore pre-fix code. Judge it by its own delta against its merge-base, then read the target's
   later changes to those lines.
5. **Is there a parallel variant?** Same subject or overlapping files in another branch, PR, stash or
   worktree. Read both. A difference between older and newer code is a marker to investigate, not a
   ruling: neither side wins by default, and later work may carry refinements the owner asked for.
   Pick the survivor from content and the owner's domain rulings; record the diff to the loser.
6. **Which issues does it claim, and are they really fixed?** For each issue named in the candidate,
   check the fix against the issue's actual text. "Addressed" is not "fixed": if part remains, the
   issue stays open with the remaining count stated.
7. **Does it carry anything that must not land?** Test data, local paths, host names, secrets,
   generated bulk. Secret-scan the range with the project's scanner (or a named one such as
   gitleaks), record the command and its output file, and list file names only. No scanner available
   is "not scanned", stated as such.

Also check the other direction: for each issue or PR this campaign proposes to **close**, a written
verdict comes first, mapping every piece of it to *landed in X*, *logged as ledger row N*, *solved
elsewhere by Y* or *discarded, owner's words*. No close before the verdict; no close without the
owner's words; the branch stays after the close.

### Wording traps

- A PR body or commit message containing `closes #N`, `fixes #N` or `resolves #N` closes that issue or
  PR on merge. Use such wording only when closing N is approved. Write "relates to #N" otherwise.
- Do not copy a claim from another PR's description into a new one without re-checking it.
- "Where it lives" claims (this file only exists on branch X) need the full remote branch list read
  first.

## Part 2 - The rescue ledger

One file per campaign, `RESCUE-LEDGER.md` (layout in `templates/RECORDS.md`), append-only, in the campaign
folder. It is the only home for work that is not landing now. Chat messages, PR comments and memory
notes point to it; they do not replace it.

### Row kinds

| kind | meaning |
|---|---|
| `RE-IMPLEMENT` | the idea is wanted, the old code is not usable as is |
| `RESTAGE` | content is preserved but in an awkward shape (stash, snapshot commit) and needs turning into a normal commit |
| `RESCUED` | unique content saved to a ref, branch, draft PR or patch file |
| `PARKED` | a PR or branch held open by decision, with the reason and what would unpark it |
| `POST-MERGE` | a feature, fix or question that came up during the campaign and is deliberately not done now |
| `DEBT` | a merge made by owner override below the normal bar, or with a known gap |
| `WEAKNESS` | a defect a review found that was disclosed, not fixed |
| `UNVERIFIED` | a claim, fix commit or test result nobody independent checked |

### Every row carries

- a number, the date, the kind, one plain sentence of what it is;
- the source: full ref name and full commit sha, or full path;
- **where the content lives now**, in a form that survives cleanup: a pushed ref, an archive ref plus
  bundle, a draft PR number, or a patch file with its sha256. "Restore by sha" alone is not a
  location - an unreferenced commit is collected eventually;
- why it is not landing now, and the owner's words if they decided it;
- the next action and what done looks like;
- status (`OPEN`, `DONE in <commit/PR>`, `DROPPED - owner's words`), and when the location was last
  verified.

### Rules

- **Log at the moment, not later.** A feature raised mid-merge is logged and not built ("not now, but
  log it for after the merge"). An override merge gets its `DEBT` row in the same step as the merge;
  campaigns that deferred these ended with rows missing.
- **Keep rule.** Any branch, folder, stash or file named in an `OPEN` row stays off every removal list
  until the owner closes the row.
- **Fix commits count.** A commit made after the last independent review is an `UNVERIFIED` row until
  re-reviewed.
- **The ledger itself must survive.** It is a local file; keep a hash-checked copy in a second durable
  place (or commit it on a pushed branch when the owner approves the push) and verify the copy at
  close.
- **Verify locations at close.** For each open row run `git cat-file -e <sha>`,
  `git ls-remote origin <ref>` or re-hash the patch file. A row whose location no longer resolves is
  reported at once.
- **Tracker issues are optional and outward-facing.** If the owner wants ledger rows as issues, draft
  the titles and bodies, show them, and open them only on the owner's words. Record the issue number
  back in the row.

## Part 3 - Rescue mechanics

Preserve first, decide later. Everything here except the last bullet is create-only and touches no
working tree. The last bullet (rescue branch and draft PR) is not part of the preserve phase: it
needs the owner's push approval (`Yes, push <branch>`), a separate `Yes, draft PR <branch>` before the
PR is opened, and its own worktree.

- **Archive ref for any at-risk commit** (local-only branch tip, worktree HEAD, stash, dangling
  commit): `git update-ref "refs/archive/<campaign>/<name>" <sha> <zero-oid>`. Then one bundle of the
  namespace, verified with `git bundle verify`, stored outside Temp and outside any removal scope.
- **Stashes hold three things.** `<stash>^1` is the base, `<stash>^2` the index, `<stash>^3` the
  untracked files (when present). Read `git diff <stash>^1 <stash>` and `git ls-tree -r <stash>^3`;
  an unfinished feature can sit entirely in `^3`.
- **Uncommitted or unpushed edits**: `git diff --binary --output="<campaign>\patches\<name>.patch"`
  (and again with `--cached`), with sha256 recorded and a note of the base commit. Do not use shell
  redirection (`>`): it can re-encode the bytes. A diff holds no untracked files; list those and save
  them as only-copies below.
- **Ignored and untracked only-copies** (`.env.local`, run logs, plan files): they are in no commit.
  List by name and size and never print contents. Ask before saving: the owner chooses archive, secret
  store or keep, and secret files are never copied on the agent's own decision. Copies are made with a
  hash check on both sides. Until the owner answers, the file stays where it is and its folder stays
  off every removal list.
- **Rescue branch and draft PR**, on `Yes, push <branch>`: branch from clean target in a
  fresh worktree under `scratch\` (never the primary checkout), copy
  files byte for byte under a dated folder with a `MANIFEST.tsv` of sha256 values, stage with
  `git add -- <explicit paths>` (never `-A`), commit with `-F <message file>`, push by explicit
  refspec, confirm with `git ls-remote`, and, only after the owner's separate `Yes, draft PR <branch>`, open with
  `gh pr create --draft --body-file`. Rescue PRs are
  drafts. Check the remote's visibility and secret-scan before any push; never push working state to
  a public repo without the owner's words.

## Done means

`PRIOR-WORK.tsv` has a row for every candidate with all seven answers or an explicit `UNKNOWN`; every
item not merged has a ledger row with a location that resolved when last checked; every closure has a
written verdict; and the close-out report states how many rows are open, by kind.
