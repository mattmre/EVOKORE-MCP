# Phase <N> receipt - <name> - <YYYY-MM-DD HH:MM UTC>

| field | value |
|---|---|
| list file | `<absolute path>` |
| list sha256 | |
| rows listed | |
| owner approval (verbatim) | "<exact words>" - <who>, <when> |
| open questions | none / all answered (see list header) |
| dry run read | `<list>.dry-run.tsv` |
| rows gone | <n> of <listed> |
| SKIP-CHANGED / STILL-PRESENT / REFUSED | <n> - each returned to the owner, not retried |
| logical bytes removed (hardlink-aware) | |
| observed free space per drive (before -> after) | |
| delete log | `<list>.delete-log.tsv` |
| history (undo shas) | `<list>.history.jsonl` |
| `worktree prune --dry-run -v` output | <copied> |

## Preservation that this phase relied on

| item | archive path | sha256 / verify result |
|---|---|---|

## Left in place

| path | why | size |
|---|---|---|

Scratch folders left (removable only through a new reviewed list): `<path>` (<size>).

Temporary index files left in the evidence `scratch\` (snapshot recipes, reference.md section 6),
removable only under an approved full-path list; every full path, then the total size:
`<full path>` (<size>), ... total <size>.

## References repointed

| file:line | old | new |
|---|---|---|

## Plain status

- Done and verified:
- Done, not verified:
- Skipped, and why:
- Unknown:
