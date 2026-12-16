# Owner decisions - <repo> cleanup

Every approval, ruling and answer, in the owner's exact words. Agents append; never edit past rows.
An approval covers exactly one list file (by sha256) and expires; a ruling stands until a later row
supersedes it by name.

| # | when (UTC) | type | owner's exact words | covers (list path + sha256, or items) | expires / superseded by |
|---|---|---|---|---|---|
| 1 | | ruling / approval / answer / waiver | "" | | |

Types:
- **ruling** - standing instruction ("keep all remaining items", "never touch X").
- **approval** - "Yes, all N" for one list.
- **answer** - reply to an open question (copied into the list header as an `# ANSWERED:` line before the list is rebuilt).
- **waiver** - an explicit relaxation (e.g. "no need to hash the model files").
