# Lessons behind the merge-campaign workflow

Distilled from three days of session logs (13-16 November 2026) across merge and cleanup campaigns on
nine multi-language production repositories spanning TypeScript, Python, Rust, and web applications. Eleven helper agents read the logs; the
lead agent judged and wrote the rules. Quotes are the owner's words as they appear in the logs.
Whether each logged action really happened rests on what the sessions recorded about themselves.

Each entry names the rule it produced and the file that carries it.

## Part 1 - Owner instructions that changed the method

| # | the owner said | what it changed | carried by |
|---|---|---|---|
| 1 | "I don't want to delete any work trees that have not been included in our GitHub or made a PR for. I also don't want to lose any logs or inference…" | Preserve before remove; logs and evidence are kept by default | `stages/4-owner-gated-cleanup.md` defaults |
| 2 | "Show the list" / "Show me the list first" / "show the list but also show the verified analysis and recommendation" | Every removal list is shown in full with evidence and a recommendation, before approval | `stages/4-owner-gated-cleanup.md` step 3 |
| 3 | "confirm we have analyzed and by your recommendation we should delete these" | Approval follows a stated analysis, not a bare list | `stages/4-owner-gated-cleanup.md` step 1 |
| 4 | "did you check the remote ones for content to see if we needed or they had anything unique?" | Commit identity is not content proof; branches are compared by content | `stages/1-inventory-and-proof.md` ladder |
| 5 | "its not always about newer wins either, its just a big marker for us to do introspection and investigation" | Older-versus-newer is a lead; both sides are read | `stages/1-inventory-and-proof.md` rule 3 |
| 6 | "Investigate the code… true analysis at a higher level… Validate via code." / "analyze and give me directional guidance on these decisions in a matrix with recommendations after you analyze by code" | Verdicts come from reading code; decisions arrive as a matrix | `SKILL.md` decision rounds |
| 7 | "I'm actually waiting on you to give me advice, recommendations, and steps forward… identifying any dry run conflicts… a decision round… 5 items at a time, until we're done with the entire merge plan." | The agent drives; decisions come in rounds of five with dry-run findings | `SKILL.md` decision rounds |
| 8 | "I don't want to make any decisions that are haphazard. Not knowing is a recipe for failure." / "From now on, if we encounter something like this, please dig into it and do the analysis" | Analysis before any question | `SKILL.md` rule 3 |
| 9 | "It seems like we've just sloppily put this into a decision channel for me" / "recommendations are pretty thin… you don't have concrete forward-moving steps for me that are validated" / "you haven't looked into it and analyzed it enough" | Thin items are not ready for a round; only validated recommendations come back | `SKILL.md` decision rounds |
| 10 | "make sure to analyze and verify before we blindly accept recommendations" | Helper recommendations are verified by the lead | `SKILL.md` rule 8 |
| 11 | "which module, i dont want to be gutting large implementations we wanted. investigate and give me a better recommendation." / "It seems odd that we're just keeping this huge chunk" | A close or keep of a large piece states what is lost and where it lives | `SKILL.md` decision rounds |
| 12 | "I'd rather have it organized and either merged, logged, or discarded" | The three end states | `stages/2-prior-work-and-rescue-ledger.md` |
| 13 | "not now but log for work to be done after the merge is complete" / "just note the items from those earlier PRs as reimplementation targets post merge." | Mid-merge ideas and old PRs become ledger rows, written fresh later | ledger kinds `POST-MERGE`, `RE-IMPLEMENT` |
| 14 | "get them into some sort of troubleshooting workflow… I don't want to lose these since we know about them" | Known defects and unconfirmed hypotheses are tracked, not dropped | ledger kinds `WEAKNESS`, `UNVERIFIED` |
| 15 | "before you do that, have we done all the post merge reimplementation and rescues?" | A rescue audit is mandatory before the last hard-to-undo step (it found four missed items) | `stages/3-merge-rehearsal.md` step 7 |
| 16 | "but what are all of these, do we lose a bunch of implemented code that we likely wanted to keep?" | Stashes are read in full, including untracked files | ledger part 3 |
| 17 | "have we gone through and tried to figure out why they exist and what needs to now be done with these residual files?" | "Why does it exist" before removal (found 26 only-copies) | `stages/4-owner-gated-cleanup.md` step 3 |
| 18 | "these might need more investigation and consideration rather than just saving them… needs proper analysis" / "copy them and have a mid-tier inspector set of agents go through and tell us what they are" | Unknown content is copied out and described before any ruling | `stages/1-inventory-and-proof.md` rung 7 |
| 19 | "Please use mid-tier inspector and Opus 5.5 Medium subagents to save tokens… frontier reasoning as advisor/planner/judge" | Roles by capability: cheaper readers, strongest system as judge (the products named are what the owner used; any provider's will do) | `SKILL.md` roles |
| 20 | "make sure we aren't forcing CI/CD on github as a gate by default" / "github actions will never be paid" | Hosted CI weight is the owner's call; local proof and independent review decide | `stages/3-merge-rehearsal.md` rule 4 |
| 21 | "do at least a few rounds of code review and verify and fix any issues. Then run through a merge plan and get them all merged." | Review rounds precede the merge plan; fixes are re-reviewed | `stages/3-merge-rehearsal.md` step 4 |
| 22 | "DO NOT ACCESS OFF-LIMITS VOLUMES" / "OneDrive … should never be accessed." | Off-limits list in the charter; never enumerate drives (a probe hung 186 processes) | `SKILL.md` charter |
| 23 | "store this in the repo not some random temp folder. anything to do with this repo needs to be in its repo folder" | Campaign records live somewhere durable the owner names | `SKILL.md` charter |
| 24 | "I just dont want copies and tons of worktrees and branches and tests and temp runs etc all over the place" | Bulk goes under `scratch\`, listed as removable in receipts; test data never goes in the repo | `stages/4-owner-gated-cleanup.md` scratch rule |
| 25 | "im not even sure what the hell this is, explain please" / "tell me why it couldn't be done… It doesn't make sense" | Plain language; blockers are explained | `SKILL.md` decision rounds |
| 26 | "Show me a matrix of what was completed while I was out… outstanding issues… analyze any of those that haven't been analyzed" | Return briefing after unattended work | `SKILL.md` owner-away |
| 27 | Short approvals: "Yes, merge 1030", "Yes, delete those 19", "Yes, close 980", "Yes, remove all 4", "Yes, draft PR", "Yes, post both" | One short phrase per action; "do all" never covers a merge or a removal | `SKILL.md` approvals |
| 28 | "Do not start another cargo while a cargo or rustc process is running." | One heavy build at a time | `stages/3-merge-rehearsal.md` gate hygiene |
| 29 | On stacked PRs: analyse and dry-run whether they should combine | Both shapes are tested before recommending | `stages/3-merge-rehearsal.md` step 1 |

## Part 2 - Weaknesses found and the rule that now prevents each

### Proof and analysis

| what went wrong | rule |
|---|---|
| Safety judged by commit identity only; a branch with about 197 unique files was nearly deleted | Proof ladder; rungs 4-6 are leads, rung 7 decides |
| Squash merges hid shared history: 76 "conflicts" were 23; "unique" commits over-counted | Compare tip to merged PR head; re-measure conflicts with the real merge base |
| "On main in another form" judged from names and history, not line by line | Present means wired; read both sides |
| Advice to drop a PR came from topics never read change by change | A close verdict accounts for every piece |
| An old closure ("known not to work") was later shown wrong | Old closures are leads; re-test the reason |
| "All four stashes are on the remote" was false - two files matched no commit | Hash-compare every stash file |
| Disk copies assumed older than the remote's; they were newer | Save first, then compare |
| Decision item described wrongly, and the owner ruled on the wrong description | Correct it and ask again; the ruling is void |

### Helpers

| what went wrong | rule |
|---|---|
| Helper "safe" verdicts came from sampling; one stopped after 2 of 62 files | Coverage statement required; partial read is `UNKNOWN` |
| Helper reports accepted without spot-checks; one brief recommended a close against its own findings | Lead re-runs the deciding check |
| A "read-only" helper ran `git fetch --prune` and dropped two refs | Forbidden commands named in every brief |
| A helper overwrote a file in the primary checkout; another left a stray file on the drive root | Helpers write only by full path in one named folder; strays go on a list |
| A gate result from a helper-owned worktree was invalid | The lead runs the gate |
| The same AI system reviewed its own work when the stronger one was unavailable | Disclose it in the request to merge |

### Testing and review

| what went wrong | rule |
|---|---|
| New tests never watched failing; some could not fail | Break the code, watch the test fail, record it |
| Test doubles masked real-system bugs | Say what was tested only against a double |
| PR descriptions held false or inflated claims; claims were copied between PRs | Line-by-line claims audit |
| Fix commits merged without re-review | A commit after the last review re-opens the proof |
| "Known baseline failures" left for days | Baseline failures are logged as ledger rows |
| Stale build output gave false type errors; a shared build cache let one worktree pass on another's output | Clear output; isolate caches or force rebuild |
| A gate recorded as passed had failed; gates timed out because hashing ran beside them | Record exit, counts and sha; nothing heavy beside a gate |
| A test exited 0 with no counts | Not a pass |
| Merges made with hosted CI as the only evidence, or with no compile at all because the build tool was busy | A gate not run is not a pass; wait or override with a `DEBT` row |
| The whole suite was never run on merged main in one campaign | Gate the merged target |
| A deploy went to the wrong directory | Check the live result |

### Records and tracking

| what went wrong | rule |
|---|---|
| Debt rows for override merges written late or never | `DEBT` row in the same step as the merge |
| Reimplementation list lived only in a local file; some rescue refs stayed local | Ledger rows name a durable location, verified at close |
| A closing keyword in a PR body closed another PR | No `closes/fixes/resolves #N` unless approved |
| A close comment named the wrong branch | Save comment texts; read the branch back after close |
| Records left in a temp folder | Durable campaign folder |
| The session stalled and the owner had to notice | Keep moving on what needs no approval; say what is running |

### Counts and sizes

| what went wrong | rule |
|---|---|
| "18 missing" was 1; 94,280 files were 160,440; 4.14 GiB freed was 3.0; "6 PRs" were 7; 118 commits were 82 | Numbers come from scripts and are reconciled |
| Git folded nested folders into one entry, understating size | Sizes from disk |
| Counts left out the root item; hand-typed totals were wrong | Count includes roots; no hand totals |
| A 21 GiB change in free space was never explained | Unexplained space is investigated, not claimed |

### Removal mechanics

| what went wrong | rule |
|---|---|
| A glob piped into a delete removed 522 folders after 3 names were shown | Never pattern-match into a delete; show every row |
| An "empty" folder held junctions into a live `node_modules` | Check for links; never follow them |
| A worktree held the only copy of `.env.local`; a repo's own cleanup deleted ignored files while reporting "clean" | List ignored files before listing a worktree |
| An empty sha turned a push into the shape of a remote branch delete | Check every sha is 40 hex before building a refspec |
| A push went to a mistyped branch name | Push by explicit refspec; confirm with `ls-remote` |
| Candidate lists went stale between rounds | Rebuild from current state; pin the list hash |
| Very long lists were handed over as a file | Name the highest whole target; otherwise ask the owner how to review |
| The guard blocked commands that mixed a size loop with deletes, and read-only commands with unlucky names | Separate checks from removals; never reword a removal past the guard |
| Dry-run merges wrote 1,257 objects and fetched 27 PR refs into the repo, first blamed on another tool | Log or isolate dry-run objects |
| Only 8 ignored files were sampled before a forced worktree removal | Full ignored list, by name and size |

## Part 3 - What held up and is kept as is

- Archive refs plus a verified bundle before anything else.
- Removal scripts that pin the list hash and row count, re-check each row, delete one literal path at
  a time and write a receipt.
- Verdict, then owner approval, then close with a written comment and the branch kept.
- Rescue as a draft PR from a fresh worktree off the target; source closed only after the rescue lands.
- Merge with `--match-head-commit`, one at a time, refreshing the next branch onto the new target.
- A comparison worktree to tell new failures from old ones.
- Refusing to act on "get rid of the test garbage" without a list.
- Disclosing mistakes at once, including the agent's own.
- Reports from other sessions relayed as unverified.
