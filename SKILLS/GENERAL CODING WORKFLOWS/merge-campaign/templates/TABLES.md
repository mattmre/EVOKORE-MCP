# Table layouts

Tab-separated files use these header rows exactly. One row per item. Empty is not allowed: write
`UNKNOWN` or `n/a`.

## CATALOG.tsv

```
id	class	full_name_or_path	sha	verdict	rung	evidence_path	not_checked	checked_by	bytes	files	notes
```

`class`: local-branch, remote-branch, tag, other-ref, pr, worktree, stash, uncommitted, unreachable,
sibling-copy, folder. `verdict`: ABSORBED, SUPERSEDED, UNIQUE-WANTED, UNIQUE-UNDECIDED, EMPTY,
REGENERABLE, PROTECTED, UNKNOWN. `rung`: 1-7.

## PRIOR-WORK.tsv

```
candidate	sha	q1_landed_other_shape	q2_reverted	q3_closed_why_still_true	q4_undoes_later_fix	q5_parallel_variant	q6_issues_really_fixed	q7_must_not_land	evidence_path	queried_at
```

## merge-dryrun.tsv

```
time	target_sha	tip_sha	candidate	merge_base_used	exit	result_tree	conflicted_paths	notes
```

## Removal list (`removal-list-<n>.tsv`)

First lines, as comments: `# built_at`, `# rows`, `# total_bytes`, `# built_by_script`.

```
row	kind	full_literal_target	sha_if_ref	verdict	bytes	files	force_needed	evidence_path	why_it_exists
```

A `# REFUSED` section follows with rows that failed a check and the reason.

## Removal result (`removal-result-<n>.tsv`)

```
row	full_literal_target	precheck	command	result	gone_verified	time
```
