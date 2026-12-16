# repo-sprawl-merge-cleanup - specification

Companion to [SKILL.md](SKILL.md). SKILL.md says what to do in what order; this file says exactly what
each check must establish, which read-only commands establish it, and what each evidence file holds.
There is no tool to run: the agent performs every check itself, with git and the shell, and writes
the evidence files described here. A check the agent cannot perform, or whose result it cannot read,
fails closed: the item is PROTECTED or the row is refused.

Sections: 1 conventions, 2 evidence folder, 3 inventory, 4 folder scan, 5 absorption proof,
6 preservation, 7 archives, 8 fingerprints, 9 row checks, 10 reviewed list and approval,
11 deletion, 12 receipts, 13 gotcha checklist, 14 read-only git techniques, 15 Windows notes,
16 limits of the absorption proof, 17 where the method comes from.

## 1. Conventions (apply to every section)

- **git**: always `git -C <absolute path> ...` with `GIT_OPTIONAL_LOCKS=0` (status and diff then
  never rewrite the index), `GIT_TERMINAL_PROMPT=0` and `LC_ALL=C`. A non-zero exit you did not
  expect stops the check; it is never treated as "nothing found".
- **Arguments**: branch names, remote names, paths and shas come from the repo, so others may have
  chosen them. Pass each one as a single quoted argument (`"$NAME"` in POSIX shells, a variable or
  single-quoted literal in PowerShell), or call git through an argv API (an argument array, no shell).
  Never splice one into an unquoted command, an `eval`, `sh -c` / `cmd /c` string or a here-string.
  `git check-ref-format` accepts names like `x;printf${IFS}hi;#`, so it is no defence on its own.
  Never act on a path through `cmd.exe` (`cmd /c`, `.bat`/`.cmd` files): it expands `%NAME%` (and
  `!NAME!` with delayed expansion) even inside double quotes, so the path run is not the path
  reviewed. On Windows, act through PowerShell 7+ with `-LiteralPath` or a .NET call.
  In the recipes below, upper-case placeholders (`NAME`, `REMOTE`, `REVIEWED_SHA`, `PATH`, `REPO`)
  are always written quoted.
- **PowerShell and native git**: a failing native command does not stop a PowerShell script, so the
  PowerShell recipes call git through one checked wrapper, defined once per session:

  ```powershell
  $GitExe = (Get-Command git -CommandType Application | Select-Object -First 1).Source
  function Invoke-GitChecked { $o = & $GitExe @args; if ($LASTEXITCODE -ne 0) { throw "git $($args -join ' ') exited $LASTEXITCODE" }; $o }
  ```

  Never name the wrapper `git` or `Git`: a function wins over a native program (command names are
  case-insensitive), so `function Git { & git @args }` calls itself forever and also breaks every
  plain `git` call in the session. The wrapper calls the program by the path found with
  `-CommandType Application`, so it cannot find itself.
- **Literal path**: a path that may be acted on must be absolute; have no `.` or `..` component; on
  Windows have no component ending in `.` or a space (Win32 strips them, so the name shown is not
  the name deleted); contain none of `*`, `?`, `[`; not start with `#` (it would read as a comment in
  a TSV); not be a drive or filesystem root; and its real path (all links, junctions, subst drives
  and 8.3 short names resolved) must equal the path as written, compared case-insensitively on
  Windows. A path that fails any of these is never acted on.
- **Inside / overlap**: compare normalised paths (absolute, case-folded on Windows, trailing
  separator removed except on a root). Child is inside parent only if equal or it starts with
  parent plus a separator (`C:\fo` does not contain `C:\foo`). Two paths overlap if either is inside
  the other as written **or** after resolving links on both sides.
- **Temp**: `%TEMP%`, `%TMP%`, `%LOCALAPPDATA%\Temp`, `$TMPDIR`, `/tmp`. Other tools purge these.
  Nothing preserved (archive, copy, bundle, receipt, evidence) may live there.
- **Reparse point / link**: a symlink, or on Windows any entry with `FILE_ATTRIBUTE_REPARSE_POINT`
  (0x400) - junctions, mount points, directory symlinks, cloud placeholders. Inspect with lstat
  semantics (`find` without `-L`, `Get-Item -Force` `.Attributes`/`.LinkTarget`), never by following.
  A relative link target is resolved against the link's own folder. An unreadable target is UNKNOWN.
- **Hash**: sha256 of the raw bytes. **CRLF-normalised compare**: replace `\r\n` with `\n` on both
  sides (a lone `\r` stays); a difference that is only CRLF is not a content change.
- **Time**: UTC, `YYYY-MM-DDTHH:MM:SSZ`.
- **TSV**: UTF-8, LF, one header row, tab-separated; tabs and newlines inside a value replaced by a
  space. Lines starting with `# ` before the header are comments (banner, settings, questions).
- **Sizes**: report binary units (GiB = 2^30). Keep logical size, hardlink-aware freed size and
  observed free space apart; never present one as another.
- **Searches**: do read-only searches with `rg`, `git grep` or Python. A deletion-blocking hook can
  trip on shell loops that merely mention a delete command; never reword a blocked delete.

## 2. Evidence folder

One folder per campaign, outside every removal scope and outside Temp, e.g.
`<repo>/out/sprawl-YYYYMMDD/` or a folder on another drive. **Outside the repo, or inside it only
when git ignores it**: before writing anything, run `git -C REPO check-ignore -v -- EVIDENCE` (exit
0 = ignored; it prints the rule) and, for a folder inside the repo, add it to `.git/info/exclude`
(local, never committed) if no rule covers it. A tracked or un-ignored evidence folder gets swept
into the next `git add -A` or commit, and the keep-set archives and `.env*` copies may hold secrets
(section 7). Never put the evidence folder under a path a list will remove, and never inside a
worktree that is a row. Layout:

| path | written in | holds |
|---|---|---|
| `inventory/` | step 1 | section 3 files |
| `scan-<name>/` | step 1 | section 4 files, one folder per scanned folder |
| `absorb/` | step 2 | section 5 files, one set per branch or worktree |
| `MERGE-PLAN.md`, `owner-decisions.md` | steps 2-3 | from `templates/` |
| `preserve/` | step 4 | section 6 files |
| `phaseN-candidates.tsv` | step 5 | input rows (`templates/candidates.tsv`) |
| `phaseN-list.tsv` (+ `.refused.tsv`, `.manifests/`) | step 5 | section 10 |
| `phaseN-list.tsv.approval.json` | step 5 | section 10.4 |
| `phaseN-list.tsv.dry-run.tsv`, `.delete-log.tsv`, `.history.jsonl` | step 5 | section 11 |
| `phaseN-receipt.md` | step 7 | `templates/phase-receipt.md` |

Bulk data a check creates (copied inputs, databases) goes under `<evidence>/scratch/`; evidence stays
outside it. Removing `scratch/` follows the deletion rules like anything else.

## 3. Inventory (read-only)

Before anything else, record the sha256 of every worktree's index file (`git -C WT rev-parse
--git-path index`, resolved against WT; `none` if absent, `unreadable` if it cannot be read). Record
them again **after the last inventory command** (PRs included). Any change means something else is
writing - another session, an editor, a hook. Stop and find it; do not continue on a moving repo.

Resolve the target: `git rev-parse --verify TARGET^{commit}`.

**Relation to target** (used for every commit below):
`in_target` = `git merge-base --is-ancestor SHA TARGET` (exit 0 `yes`, 1 `no`, other `error`);
`behind ahead` = `git rev-list --left-right --count TARGET...SHA`;
`own_delta` = `git diff --shortstat $(git merge-base TARGET SHA) SHA` (the branch's own change).

`inventory/worktrees.tsv` - from `git worktree list --porcelain` (lines `worktree`, `HEAD`,
`branch refs/heads/X`, `detached`, `bare`, `locked [reason]`, `prunable [reason]`). The **first**
entry is the primary checkout: role `PRIMARY (protected)`. Columns:
`path, exists, head, branch, tracked_changes, untracked, ignored, head_in_target, ahead, behind,
own_delta_vs_merge_base, locked, prunable, role`. Counts come from `git -C WT status --porcelain=v1
-z --untracked-files=normal --ignored=matching --ignore-submodules=none` (`??` untracked, `!!`
ignored, anything else tracked; an `R`/`C` entry carries an extra old-path field). If `git -C WT
rev-parse --git-dir` fails the counts are `?`, and `?` counts as dirty.

Also list folders that look like worktrees (contain a `.git` file or folder) but are **not**
registered; they are their own items, never covered by a registered row.

`inventory/branches.tsv` - `git for-each-ref --format='%(refname)%09%(objectname)%09%(upstream:short)%09%(committerdate:iso-strict)%09%(subject)' refs/heads refs/remotes`,
skipping `*/HEAD`. Columns: `kind (local|remote), name, sha, upstream, same_name_on_remote
(same|differs|LOCAL-ONLY), in_target, ahead, behind, own_delta_vs_merge_base, worktree (where it is
checked out), committer_date, subject`. Read the branch reflog (`git reflog show refs/heads/B`) when
the question is "never committed" versus "merged"; no reflog means unknown.

`inventory/stashes.tsv` - `git stash list --format='%gd%x09%H%x09%ci%x09%s'`, plus `in_target`.

`inventory/dangling.tsv` - commits from `git fsck --unreachable --no-reflogs --no-progress` (lines
`unreachable commit SHA`), with date and subject from `git log -1 --format='%ci%x09%s' SHA`.
`--no-reflogs` means commits held only by a reflog are listed too - they are at risk on the next gc.

`inventory/prs.tsv` - open PRs, **fail closed**, one query **per GitHub repo that has branch rows,
plus the upstream repos of every fork among them**:
`gh pr list --repo OWNER/NAME --state open --limit 1001 --json
number,headRefName,baseRefName,headRefOid,isDraft,title`. Never rely on gh's guess from the current
folder: pass `--repo` explicitly, resolved from the remote's URL. Do this for **every remote** that
has a remote-branch row, and for every remote of the repo when local branch rows exist (a local
branch can be the head or base of a PR in a fork or in the upstream).

**Resolve each remote's OWNER/NAME.** The URL from `git remote get-url REMOTE` must match this
expression, case-sensitively and anchored at both ends, the same expression in both recipes below:

    ^(https://github\.com/|ssh://git@github\.com/|git@github\.com:)([A-Za-z0-9._-]+)/([A-Za-z0-9._-]+)/?$

Group 2 is OWNER; group 3 is NAME with one trailing `.git` removed. Both must be non-empty and not
`.` or `..`. Everything else is `UNRESOLVED`: another host (GitHub Enterprise included), a local path,
`https://github.com/o/n/extra`, `https://evil.example/github.com/o/n`, `https://mygithub.com/o/n`,
`git@github.com/o/n`, a URL with credentials, a different letter case in the host. An UNRESOLVED
remote (the recipes print a `REMOTE<TAB>UNRESOLVED<TAB>URL` line) is recorded as `repo=UNRESOLVED REMOTE`
in the file header and **all** its rows are `REFUSED`
(`PR-STATE-UNKNOWN`, check 23). There is no "check by eye" step. The one way past it is an
`# ANSWERED:` line in which the owner names the exact host (for example a GitHub Enterprise host); the
same expression is then run with that host in place of `github.com` (dots escaped), `gh` is given
`--repo HOST/OWNER/NAME`, and `gh auth status --hostname HOST` must show a login. A host the owner did
not name stays UNRESOLVED.

**Forks.** A PR from a fork's branch into the upstream lives in the **upstream** repo, so `gh pr list
--repo <fork>` never returns it, yet deleting the fork's branch closes it. For every resolved
OWNER/NAME run `gh api "repos/OWNER/NAME" --jq '[.fork, (.parent.full_name // ""), (.source.full_name
// "")] | @tsv'` (equivalently `gh repo view OWNER/NAME --json isFork,parent`):
- `false`: only that repo is queried.
- `true` with a parent (and a source, when it differs): the parent and the source are queried too (the
  "upstreams"), as described next.
- the call fails, the answer is not `true`/`false`, or it is `true` with an empty or malformed parent
  (a private or deleted upstream): the recipes print a `REMOTE<TAB>FORK-UNRESOLVED<TAB>OWNER/NAME`
  line; record `fork=UNRESOLVED REMOTE` in the file header; every row that depends on that remote is
  `REFUSED` (`PR-STATE-UNKNOWN`). Unknown is protected.

An upstream is asked **by branch name**, twice: its full list holds other people's PRs and can pass
gh's 1000-entry limit. For every distinct branch name that exists under `refs/remotes/REMOTE/` (not
`HEAD`) or as a local branch, and passes check 24's character rule, run `gh pr list --repo UPSTREAM
--state open --head=NAME --limit 1001 --json number,headRefName,baseRefName,headRefOid,isDraft,title`
(PRs headed by NAME, check 25) and the same with `--base=NAME` (PRs stacked on NAME, check 26). gh's
`--head` takes a branch name only (no `OWNER:BRANCH` form), so a PR whose head is a same-named branch
in some other fork comes back too; check 25 counts it, which is deliberately conservative (it
refuses, it never deletes). Upstream answers are written to `inventory/prs.REMOTE.up.UPSTREAM.tsv`
(`UPSTREAM` with `/` as `__`; two lines per name: `NAME<TAB>head<TAB>JSON` and
`NAME<TAB>base<TAB>JSON`) and are validated like any other query (below). A PR into a sibling fork
(neither parent nor source) cannot be enumerated: section 16.

Bash:

    set -euo pipefail
    export LC_ALL=C GIT_TERMINAL_PROMPT=0
    re='^(https://github\.com/|ssh://git@github\.com/|git@github\.com:)([A-Za-z0-9._-]+)/([A-Za-z0-9._-]+)/?$'
    nwo_of() {                                   # prints OWNER/NAME; returns 1 if not exactly that form
      local o n
      [[ $1 =~ $re ]] || return 1
      o=${BASH_REMATCH[2]}; n=${BASH_REMATCH[3]%.git}
      [[ -n $n && $n != . && $n != .. && $o != . && $o != .. ]] || return 1
      printf '%s/%s\n' "$o" "$n"
    }
    ups_of() {                       # $1 isFork  $2 parent  $3 source -> upstream OWNER/NAMEs, one per line; 1 = unknown
      local rx='^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$'
      case $1 in
        false) return 0 ;;
        true) [[ $2 =~ $rx ]] || return 1
              printf '%s\n' "$2"
              if [ -n "$3" ]; then [[ $3 =~ $rx ]] || return 1; [ "$3" = "$2" ] || printf '%s\n' "$3"; fi ;;
        *) return 1 ;;
      esac
    }
    FIELDS=number,headRefName,baseRefName,headRefOid,isDraft,title
    declare -A queried=()
    mapfile -t remotes < <(git -C "$REPO" remote)
    for r in "${remotes[@]}"; do
      [[ $r =~ ^[A-Za-z0-9._-]+$ && $r != -* ]] || { printf '%s\tUNRESOLVED\tremote name\n' "$r"; continue; }
      url=$(git -C "$REPO" remote get-url "$r")
      nwo=$(nwo_of "$url") || { printf '%s\tUNRESOLVED\t%s\n' "$r" "$url"; continue; }
      info=$(gh api "repos/$nwo" --jq '[.fork, (.parent.full_name // ""), (.source.full_name // "")] | @tsv') \
        || { printf '%s\tFORK-UNRESOLVED\t%s\n' "$r" "$nwo"; continue; }
      IFS=$'\t' read -r isfork parent source <<<"$info"
      upstreams=$(ups_of "$isfork" "$parent" "$source") \
        || { printf '%s\tFORK-UNRESOLVED\t%s\n' "$r" "$nwo"; continue; }
      mapfile -t ups <<<"$upstreams"
      if [ -z "${queried[$nwo]:-}" ]; then            # two remotes with the same OWNER/NAME: queried once
        queried[$nwo]=1
        date -u +%Y-%m-%dT%H:%M:%SZ > "inventory/prs.$r.queried_at"
        timeout 120 gh pr list --repo="$nwo" --state open --limit 1001 --json "$FIELDS" > "inventory/prs.$r.json"
        n=$( { grep -o '"number":' "inventory/prs.$r.json" || true; } | wc -l)     # grep exits 1 on an empty list
        [ "$(head -c1 "inventory/prs.$r.json")" = '[' ] && [ "$n" -le 1000 ] || { echo "FAILED $nwo (not a list, or truncated)" >&2; exit 1; }
      fi
      for u in "${ups[@]:-}"; do
        [ -n "$u" ] || continue
        out="inventory/prs.$r.up.${u//\//__}.tsv"; : > "$out"
        { git -C "$REPO" for-each-ref --format='%(refname)' "refs/remotes/$r/" | while IFS= read -r ref; do printf '%s\n' "${ref#refs/remotes/$r/}"; done
          git -C "$REPO" for-each-ref --format='%(refname)' refs/heads/ | while IFS= read -r ref; do printf '%s\n' "${ref#refs/heads/}"; done
        } | LC_ALL=C sort -u | while IFS= read -r name; do
          [ "$name" = HEAD ] && continue
          [[ $name =~ ^[A-Za-z0-9._/@+-]+$ && $name != -* ]] || continue     # check 24 refuses such rows anyway
          for by in head base; do                    # PRs headed by NAME, and PRs stacked on NAME
            json=$(timeout 120 gh pr list --repo="$u" --state open --"$by"="$name" --limit 1001 --json "$FIELDS")
            n=$( { grep -o '"number":' <<<"$json" || true; } | wc -l)
            { [ "${json:0:1}" = '[' ] && [ "$n" -le 1000 ]; } || { echo "FAILED $u $by $name (not a list, or truncated)" >&2; exit 1; }
            printf '%s\t%s\t%s\n' "$name" "$by" "$json" >> "$out"
          done
        done
      done
    done

PowerShell 7 (uses `Invoke-GitChecked` from section 1; the same regular expression, matched
case-sensitively):

    $ErrorActionPreference = 'Stop'
    $re = '^(https://github\.com/|ssh://git@github\.com/|git@github\.com:)([A-Za-z0-9._-]+)/([A-Za-z0-9._-]+)/?\z'
    function Get-GhNwo([string]$url) {           # OWNER/NAME, or $null if not exactly that form
      if ($url -cnotmatch $re) { return $null }
      $o = $Matches[2]; $n = $Matches[3] -creplace '\.git\z', ''
      if ($n -eq '' -or $n -eq '.' -or $n -eq '..' -or $o -eq '.' -or $o -eq '..') { return $null }
      "$o/$n"
    }
    function Get-Upstreams([string]$isfork, [string]$parent, [string]$source) {   # array, or $null = unknown
      $rx = '^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+\z'
      if ($isfork -ceq 'false') { return ,@() }
      if ($isfork -cne 'true' -or $parent -cnotmatch $rx) { return $null }
      $u = @($parent)
      if ($source -cne '') {
        if ($source -cnotmatch $rx) { return $null }
        if ($source -cne $parent) { $u += $source }
      }
      ,$u
    }
    $fields = 'number,headRefName,baseRefName,headRefOid,isDraft,title'
    $queried = @{}
    foreach ($r in @(Invoke-GitChecked -C $repo remote)) {
      if ($r -cnotmatch '^[A-Za-z0-9._-]+\z' -or $r.StartsWith('-')) { "$r`tUNRESOLVED`tremote name"; continue }
      $url = Invoke-GitChecked -C $repo remote get-url $r
      $nwo = Get-GhNwo $url
      if (-not $nwo) { "$r`tUNRESOLVED`t$url"; continue }
      $info = gh api "repos/$nwo" --jq '[.fork, (.parent.full_name // ""), (.source.full_name // "")] | @tsv'
      if ($LASTEXITCODE -ne 0) { "$r`tFORK-UNRESOLVED`t$nwo"; continue }
      $isfork, $parent, $source = ([string]$info).Split("`t")
      $ups = Get-Upstreams $isfork $parent $source
      if ($null -eq $ups) { "$r`tFORK-UNRESOLVED`t$nwo"; continue }
      if (-not $queried.ContainsKey($nwo)) {          # same OWNER/NAME behind two remotes: queried once
        $queried[$nwo] = $true
        [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ') | Set-Content "inventory/prs.$r.queried_at"
        $json = (gh pr list --repo=$nwo --state open --limit 1001 --json $fields) -join "`n"
        if ($LASTEXITCODE -ne 0) { throw "gh pr list failed for $nwo" }  # native exit codes do not stop a script
        $list = @($json | ConvertFrom-Json)
        if ($json -notmatch '^\s*\[' -or $list.Count -gt 1000) { throw "FAILED $nwo (not a list, or truncated)" }
        $json | Set-Content -Encoding utf8 "inventory/prs.$r.json"
      }
      foreach ($u in $ups) {
        $names = @(Invoke-GitChecked -C $repo for-each-ref --format='%(refname)' "refs/remotes/$r/" | ForEach-Object { $_.Substring("refs/remotes/$r/".Length) }) +
                 @(Invoke-GitChecked -C $repo for-each-ref --format='%(refname)' refs/heads/ | ForEach-Object { $_.Substring('refs/heads/'.Length) })
        $lines = foreach ($name in ($names | Sort-Object -Unique -CaseSensitive)) {
          if ($name -ceq 'HEAD' -or $name -cnotmatch '^[A-Za-z0-9._/@+-]+\z' -or $name.StartsWith('-')) { continue }
          foreach ($by in 'head', 'base') {            # PRs headed by NAME, and PRs stacked on NAME
            $j = (gh pr list --repo=$u --state open --$by=$name --limit 1001 --json $fields) -join "`n"
            if ($LASTEXITCODE -ne 0 -or $j -notmatch '^\s*\[' -or @($j | ConvertFrom-Json).Count -gt 1000) { throw "FAILED $u $by $name (not a list, or truncated)" }
            "$name`t$by`t$j"
          }
        }
        Set-Content -Encoding utf8 -LiteralPath "inventory/prs.$r.up.$($u.Replace('/', '__')).tsv" -Value @($lines)
      }
    }

Two remotes that resolve to the same OWNER/NAME are queried once. Both recipes accept and reject
exactly the same URLs: accepted `https://github.com/o/n`, `https://github.com/o/n.git`, `https://github.com/o/n/`, `https://github.com/o/n.git/`,
`git@github.com:o/n.git`, `ssh://git@github.com/o/n`; rejected `https://github.com/o/n/extra`,
`https://evil.example/github.com/o/n`, `https://mygithub.com/o/n`, `git@github.com/o/n`,
`https://user:tok@github.com/o/n`, `https://GitHub.com/o/n`, `https://github.com/o/.git`.

The query has failed if gh exits non-zero, returns anything but a JSON list, times out, or returns
more than 1000 entries (the list would be truncated). On failure write no `prs.tsv`; write
`prs.FAILED.txt` with the reason; every branch row stays blocked until a later query succeeds. When
a later query succeeds, rename (never delete) the old marker to `prs.FAILED.txt.cleared-<time>`.
Columns: `repo, queried_at, number, base, head, head_sha, draft, head_in_target, ff_tip_effect,
title` (`repo` is OWNER/NAME of the repo that was asked, an upstream's rows carrying the upstream's;
`queried_at` is the UTC time of that repo's query; `head` and `base`
are branch names, which is what checks 25 and 26 compare a row NAME against). `head_in_target` is
`unknown (fetch head)` when `git cat-file -e SHA^{commit}` fails. If a fast-forward of the target is being considered, set
`ff_tip_effect` for each PR whose base is the target: `WOULD AUTO-MARK MERGED` when its head is an
ancestor of the proposed tip, `no` otherwise, `unknown (fetch head)` when absent.

`inventory/INVENTORY.md` - the counts (worktrees registered / missing / dirty, local branches /
local-only / not in target, remote branches, stashes, dangling commits, open PRs or `FAILED`, PRs at
fast-forward risk), the index-hash result, and the line "Nothing here is a verdict yet; verdicts need
evidence". The counts you report must match this file.

## 4. Folder scan (read-only)

For every folder that may be cleaned. Walk it without following any link (section 1). For each
entry record relpath, type, size, mtime, link count (`st_nlink`) and, for links, target and
`target_location` (`inside` the folder, `OUTSIDE`, or `UNKNOWN`). Do not enter a link. A folder or
entry that cannot be read is recorded as a scan error and makes the scan incomplete.

**Kind** of each file, first match wins, judged on the folder parts of its relpath (lower-cased):
1. a strong bulk folder on the path -> `bulk-dir:<name>`. Strong: `target`, `node_modules`,
   `__pycache__`, `.pytest_cache`, `.mypy_cache`, `.venv`, `venv`, `.gradle`, `.next`, `.turbo`,
   `scratch`, `webview-cache`, `EBWebView`, plus any the owner names.
2. evidence extension -> `evidence` (`evidence (under <weak>)` below a weak bulk folder): `.md .json
   .jsonl .log .txt .html .htm .csv .tsv .png .jpg .jpeg .svg .xml .yaml .yml .toml .ini .patch .diff
   .sha256 .pdf .docx .doc .xlsx .xls .pptx .env` and **no extension** (`LICENSE`, `Makefile`,
   dotfiles such as `.gitignore`).
3. source extension -> `source` (same weak note): `.py .js .mjs .cjs .ts .tsx .jsx .rs .go .java .cs
   .c .h .cpp .ps1 .psm1 .sh .bash .bat .cmd .sql .css .scss`.
4. a weak bulk folder on the path -> `bulk-dir:<name>`. Weak: `dist`, `build`, `tmp`, `temp`,
   `cache`, `.cache`, `localappdata`.
5. `.exe .dll .pdb .so .dylib .lib .a .o .obj .bin .dat .duckdb .db .sqlite .sqlite3 .wal .parquet
   .arrow .onnx .gguf .safetensors .pt` -> `binary/db`.
6. `.zip .7z .tar .gz .tgz .xz .bz2 .zst .rar .cab .msi` or a split part `.z01`... -> `archive`.
7. otherwise `other`.

**Keep-set**: every `evidence` or `source` file of at most 50 MiB (the owner may change the limit),
including those under weak bulk folders, never those under strong bulk folders - plus every file the
owner names (must-keep). A must-keep entry not found is reported, not ignored. Kind is a lead: open
large unknown files and sample them before calling them regenerable.

**Freed size, hardlink-aware**: a file with `nlink <= 1` frees its size. If every link to the inode
is inside the folder, the inode is counted once. If any link lives outside, the file frees **0**.

**Outputs** in `scan-<name>/`: `files.tsv` (`relpath, bytes, kind, keep, nlink, freed_bytes,
ext_class`; `keep` is `1` or `0`; `ext_class` is `evidence`, `source` or `-` judged by the extension
alone, rules 2 and 3 above, so it still shows a `.json` under `scratch` whose `kind` is
`bulk-dir:scratch`),
`keepset.tsv` (`bytes<TAB>relpath`, no header, the copy list for section 7), `reparse.tsv`
(`relpath, type, target, target_location`), `entries.tsv` (per top-level entry: `entry, bytes,
keep_bytes, not_kept_bytes, files, newest_mtime, ext_evidence_files, ext_source_files`; the last two
count files by **extension alone** - rules 2 and 3 above - even under a strong bulk folder, so a
`.json` under `scratch` is counted although the keep-set skips it; check 15 uses them),
`scan-errors.tsv`, and with hashing `dupes.tsv`
(`sha256, relpath, note`: same content at N paths, or shared/DIFFERS against a named other copy).
`summary.json` holds the totals (`root`, `bytes`, `files`, `keep_bytes`, `scan_errors`) and the keep
rule used. `bytes` and `files` are the section 8 definitions: `bytes` is the sum of the file sizes, a
hardlinked file once per link, and `files` the number of files (folders and links are not counted).

**Figures for a sub-folder** (a row whose path is inside a scanned folder, such as
`scratch/run-0412`): `summary.json` and `entries.tsv` describe the whole scan and the top-level
entries only, so a sub-folder's figures are **summed from `files.tsv` over the rows whose `relpath`
starts with the sub-folder's relpath followed by `/`**. The trailing `/` is part of the prefix
(`scratch/run-04` must not match `scratch/run-0412/x`). Four sums: `bytes`, `files` (row count),
`keep_bytes` (`bytes` where `keep` is `1`) and `ext_files` (rows whose `ext_class` is not `-`).

```bash
# bash: $FILES = scan-<name>/files.tsv (tab separated, one header line), $REL = sub-folder relpath with
# forward slashes and no trailing slash. Prints: bytes files keep_bytes ext_files
LC_ALL=C awk -F'\t' -v p="$REL/" 'NR > 1 && substr($1, 1, length(p)) == p { b += $2; n++; if ($4 == 1) k += $2; if ($7 != "-") e++ }
  END { printf "%d %d %d %d\n", b, n, k, e }' "$FILES"
```

```powershell
# PowerShell 7: same inputs; Import-Csv reads the header line. Ordinal = case-sensitive prefix match.
$p = "$rel/"; $b = 0L; $n = 0; $k = 0L; $e = 0
Import-Csv -LiteralPath $files -Delimiter "`t" | Where-Object { $_.relpath.StartsWith($p, [StringComparison]::Ordinal) } |
  ForEach-Object { $b += [long]$_.bytes; $n++; if ($_.keep -eq '1') { $k += [long]$_.bytes }; if ($_.ext_class -ne '-') { $e++ } }
"$b $n $k $e"
```

**Gate**: any link whose target is `OUTSIDE` or `UNKNOWN` blocks the folder: a recursive delete there
could follow it. Resolve it (owner decides) before the folder is listed.

## 5. Absorption proof

Proves - or fails to prove - that a branch or a worktree adds nothing that is not already in the
target or a named other source. Sources are the target first, then each extra source the agent names
explicitly: another ref, or `dir:PATH` for a folder. A folder is never inferred from a name. A ref
source must pass `git rev-parse --verify SPEC^{commit}`.

Reading a file from a source: a ref via `git cat-file -e REF:PATH` then `git cat-file blob REF:PATH`;
a folder from disk. Mode of a file in a source: a ref via `git --literal-pathspecs ls-tree -z
--full-tree REF -- PATH` (first field); a folder on disk: `120000` for a symlink, `100755` when the
exec bit is set and file modes count, otherwise `100644`.

### 5.1 History (all recorded; any one passing is enough)
- ancestry: `git merge-base --is-ancestor ITEM TARGET`;
- merge-tree: `git merge-tree --write-tree --no-messages TARGET ITEM` exits 0 and its first token
  equals `git rev-parse TARGET^{tree}` (merging would add nothing; exit 1 is a conflict). It writes
  loose objects but no ref, index or file;
- patch-id: `git cherry TARGET ITEM` has no `+` line and at least one `-` line.

Also record the merge base and the item's own delta.

### 5.2 Content, branch (ref) mode
No merge base: no content rows; the verdict rests on 5.1 alone. Otherwise read
`git -c core.quotePath=false diff -U0 --no-color --no-ext-diff --no-renames MB REF`:
- every `diff --git` header names a file (the only name line for a binary or an empty added/deleted
  file); `deleted file mode`, `+++ /dev/null` or `Binary files ... /dev/null differ` mark a deletion;
- take each hunk's `+`/`-` body lines by the counts in its `@@ -a,b +c,d @@` header (a body line
  starting `++` or `--` is content, not a header); skip `\ No newline` lines; ignore blank lines and
  trailing whitespace; count lines as a multiset.

Judge each file:
- **deleted**: fine if any source lacks the file; otherwise orphan `(file deleted here, still present
  in every source)`.
- **binary** (NUL in the first 8192 bytes): fine only if some source holds a byte-identical copy
  (CRLF-normalised); otherwise `BINARY-DIFFERS`.
- **text**: each added line must exist in some source at least as many times as in the branch's file
  (so a duplicated line needs as many copies); each removed line must have some source holding no
  more copies than the branch's file. If no source has the file at all, it is an orphan even when it
  is empty - an empty `__init__.py`, `.gitkeep` or marker file changes behaviour.
- **mode** (when content is clean): if the mode in REF differs from the mode at MB and no source has
  REF's mode, orphan `(file mode X here, Y at base, in no source)` - a script made executable, a file
  turned into a symlink.
- a file that cannot be read from REF is a problem, never skipped.

### 5.3 Content, worktree mode
HEAD = `git -C WT rev-parse HEAD`; run 5.1 on HEAD. Each file's base is HEAD's copy.
- File list: `git -C WT status --porcelain=v1 -z --untracked-files=all --ignore-submodules=none
  --no-renames`, so both sides of a rename are judged.
- Index modes from `git -C WT ls-files --stage -z`; working-tree modes where they differ from
  `git -C WT diff --raw -z --no-renames` (new mode); untracked files' mode from disk. The exec bit
  counts unless `git -C WT config --bool core.filemode` is exactly `false`.
- A tracked folder entry (submodule) or an untracked folder holding its own `.git` (nested repo)
  blocks the verdict: `SUBMODULE-NOT-INSPECTED` / `NESTED-REPO-NOT-INSPECTED`.
- **Staged side**: when the index differs from HEAD (X is anything but a space, `?` or `!`: `A`,
  `M`, `T`, `R`, `C` or `D`), judge the staged side on its own: `D` as a deletion; otherwise the
  staged blob (`git -C WT cat-file blob ":$PATH"`) and its index mode. `T` (type changed, for example
  a file staged as a symlink) is included, so a staged mode and blob in no source is an orphan. A
  change that exists only in the index counts, even if the file on disk was reverted.
- **Working side**: `D` in Y -> judge as a deletion. Otherwise read the file from disk
  (unreadable = problem; a symlink is read with lstat as its target text and mode 120000, never
  followed) and judge: byte-identical (CRLF-normalised) to any source -> fine; NUL in
  the first 8192 bytes -> `BINARY-DIFFERS`; identical to HEAD -> unchanged; otherwise the line
  multiset rule of 5.2 against HEAD. If the **target's** copy still equals HEAD's, add the orphan
  `(target still has the old version of this file)` even when another source has every line. A new
  file in no source is an orphan even when empty. A new mode in no source is an orphan, staged or in
  the working tree.
- **Ignored files are invisible here** and are judged in section 9 (worktree rows).
- To keep tracked changes as a patch: `git -C WT diff --binary HEAD > LABEL-dirty.patch` and
  `git -C WT diff --binary --cached HEAD > LABEL-staged.patch`, with their sha256 recorded. Untracked
  files are not in either patch; copy them (section 7).

### 5.4 Verdict and outputs
`ABSORBED` only when 5.1 passes **and** no file has a problem or orphan. Otherwise `NOT-PROVEN` with
the reasons. In `absorb/`: `<label>-files.tsv` (`path, status, bytes_or_added, orphan_lines, where`),
`<label>-orphan-lines.txt` (`path<TAB>missing line or reason`), for a SUPERSEDED item a
`<label>-superseded.txt` (the surviving variant, the diff from the item to it, and the item's
`state.fingerprint`, or `sha=` for a branch: check 3), and `<label>-absorb.json` with
`generated, repo, target, item, also, checks{ancestor_of_target, merge_tree, merge_adds_nothing,
cherry_not_in_target, cherry_equivalent_in_target, merge_base, own_delta, worktree_head?,
saved_patch?}, state{recipe, fingerprint}, files_checked, orphan_lines, verdict, reasons` and the
note "ABSORBED is evidence for the plan, not permission to delete."

`state` binds the proof to what was proved. For a worktree, take its section 8 fingerprint (save the
manifest as `<label>-state.txt`) immediately before the proof and again immediately after; if the two
differ, the worktree changed during the proof: discard it and run it again. For a branch,
`fingerprint` is `sha=<the sha proved>`. A proof says nothing about any other state (check 3). Label: the ref with characters outside `[A-Za-z0-9._-]`
replaced by `_`; for a worktree, its folder name plus the first 8 hex of sha256 of its normalised
path.

## 6. Preservation (phase 0)

**Namespace**: a dedicated `refs/archive/YYYYMMDD` (never under `refs/heads`, `refs/remotes`,
`refs/tags`). Ref name: `<ns>/<kind>/<name>-<sha8>`, name sanitised to `[A-Za-z0-9._/-]`.

**What is parked**: every worktree HEAD (including missing and prunable worktrees, from their
registration); every local branch that is `LOCAL-ONLY` or not `in_target = yes`; remote branches not
in target when the owner asks; every stash; every dangling commit. Resolve each sha with
`git rev-parse --verify -q SHA^{commit}`; a missing or ambiguous object, or a worktree with no
recorded HEAD, fails phase 0.

**Create-only**: `git -C "$REPO" update-ref "$REF" "$SHA" "$ZERO"` where ZERO is 40 zeros for a
SHA-1 repo or 64 for SHA-256 (`git rev-parse --show-object-format`). Git refuses if the ref exists,
so nothing is ever overwritten. REF embeds a branch name, so it is quoted like any other dynamic
argument (section 1). SHA must be a full non-zero object id of the repo's format (the oid test of
section 11.3): an empty SHA is dropped as an argument by Windows PowerShell 5.1 and the command
would then mean something else. Record `CREATED` or the failure for each.

**Dirty worktree snapshots** (not the primary): two commits, neither touching the worktree, its real
index or HEAD:
- files on disk: a fresh temporary index seeded from HEAD, then `add -A`, `write-tree`, `commit-tree`;
- staged: a copy of the real index (`git -C WT rev-parse --git-path index`), then `write-tree` and
  `commit-tree`. Never run write-tree on the real index (it can rewrite cache data).

`GIT_INDEX_FILE` must be in force for **every** git command of a sequence, not just the first: in
`GIT_INDEX_FILE=tmp git read-tree HEAD; git add -A` the `add -A` runs against the real index and
overwrites what was staged. Export it inside a subshell that covers the whole sequence. Use absolute
temporary index paths outside the worktree (for example under `<evidence>/scratch/`):

```bash
# Any failing command must stop the sequence: -e (exit on error), -u (unset variable), pipefail.
# Without them a failed `add -A` still lets commit-tree run on a half-built tree.
set -euo pipefail
shopt -s inherit_errexit        # bash 4.4+: without it -e is switched off inside $( ... ) below
# hash the real index first; it must be identical afterwards
REAL=$(git -C "$WT" rev-parse --path-format=absolute --git-path index)
BEFORE=$(sha256sum "$REAL" | cut -d' ' -f1)
# one pair of temporary index files per worktree (LABEL, section 5.4); an existing name is a stop
IDX_FRESH="$SCRATCH/snap-fresh-$LABEL.idx"; IDX_COPY="$SCRATCH/snap-copy-$LABEL.idx"
[ ! -e "$IDX_FRESH" ] && [ ! -e "$IDX_COPY" ] || { echo "temporary index exists: stop"; exit 1; }
SNAP_FILES=$( export GIT_INDEX_FILE="$IDX_FRESH"
  git -C "$WT" read-tree HEAD
  git -C "$WT" add -A
  TREE=$(git -C "$WT" write-tree)
  git -C "$WT" commit-tree "$TREE" -p HEAD -m "snapshot (files on disk) of $WT at $NOW" )
cp "$REAL" "$IDX_COPY"
SNAP_STAGED=$( export GIT_INDEX_FILE="$IDX_COPY"
  TREE=$(git -C "$WT" write-tree)
  git -C "$WT" commit-tree "$TREE" -p HEAD -m "snapshot (staged) of $WT at $NOW" )
AFTER=$(sha256sum "$REAL" | cut -d' ' -f1)
[ "$BEFORE" = "$AFTER" ] || { echo "REAL INDEX CHANGED: stop, tell the owner"; exit 1; }
# the two commit shas are the only handle on the snapshots: validate and park them now
for s in "$SNAP_FILES" "$SNAP_STAGED"; do
  [[ "$s" =~ ^[0-9a-f]{40}([0-9a-f]{24})?$ ]] || { echo "BAD SNAPSHOT SHA '$s'"; exit 1; }
done
git -C "$REPO" update-ref "$NS/snapshot/$LABEL" "$SNAP_FILES" "$ZERO"
git -C "$REPO" update-ref "$NS/snapshot-index/$LABEL" "$SNAP_STAGED" "$ZERO"
```

```powershell
# PowerShell: a failing native command does not stop a script by itself (before 7.4 not even with
# $ErrorActionPreference = 'Stop'), so use the Invoke-GitChecked wrapper of section 1, which throws on
# a non-zero exit (plain `git` keeps working: the wrapper is not named git). Set and clear
# GIT_INDEX_FILE around the whole sequence, in try/finally.
$real = Invoke-GitChecked -C $wt rev-parse --path-format=absolute --git-path index
$before = (Get-FileHash -LiteralPath $real).Hash
# one pair of temporary index files per worktree ($label, section 5.4); an existing name is a stop
$idxFresh = "$scratch\snap-fresh-$label.idx"; $idxCopy = "$scratch\snap-copy-$label.idx"
if ((Test-Path -LiteralPath $idxFresh) -or (Test-Path -LiteralPath $idxCopy)) { throw 'temporary index exists: stop' }
try {
  $env:GIT_INDEX_FILE = $idxFresh
  Invoke-GitChecked -C $wt read-tree HEAD; Invoke-GitChecked -C $wt add -A
  $tree = Invoke-GitChecked -C $wt write-tree
  $snapFiles = Invoke-GitChecked -C $wt commit-tree $tree -p HEAD -m "snapshot (files on disk) of $wt at $now"
} finally { Remove-Item Env:GIT_INDEX_FILE -ErrorAction SilentlyContinue }
Copy-Item -LiteralPath $real -Destination $idxCopy -ErrorAction Stop
try {
  $env:GIT_INDEX_FILE = $idxCopy
  $tree = Invoke-GitChecked -C $wt write-tree
  $snapStaged = Invoke-GitChecked -C $wt commit-tree $tree -p HEAD -m "snapshot (staged) of $wt at $now"
} finally { Remove-Item Env:GIT_INDEX_FILE -ErrorAction SilentlyContinue }
if ((Get-FileHash -LiteralPath $real).Hash -ne $before) { throw 'REAL INDEX CHANGED: stop, tell the owner' }
foreach ($s in $snapFiles, $snapStaged) { if ($s -cnotmatch '^[0-9a-f]{40}([0-9a-f]{24})?\z') { throw "BAD SNAPSHOT SHA '$s'" } }
Invoke-GitChecked -C $repo update-ref "$ns/snapshot/$label" $snapFiles $zero
Invoke-GitChecked -C $repo update-ref "$ns/snapshot-index/$label" $snapStaged $zero
```

Check every command's exit code (the `set -e` and the `Invoke-GitChecked` wrapper do it for you; a
recipe you paste without them does not). If the real index's hash changed, stop: a staged state may
have been lost; report it to the owner at once. The two commits are parked under `<ns>/snapshot/` and
`<ns>/snapshot-index/` by the last two lines of each recipe; `LABEL` is the section 5.4 label.
`commit-tree` needs a committer identity (`user.name` / `user.email`, or `GIT_COMMITTER_*`); if it
has none it fails, and that is a stop, not something to patch by writing a ref by hand. Ignored
files are in neither snapshot.

**The temporary index files are not deleted by this phase.** They are evidence-folder bulk: leave
them in `<evidence>\scratch\` (their names carry the worktree label, so none is reused), and record
their full literal paths and total size in the phase receipt as removable (`templates/phase-receipt.md`,
"Scratch folders left"; a `.lock` beside one is listed too). They go only the way every other
deletion goes: in an owner-approved list of full literal paths, with the count and size shown first
(section 10, the global deletion rule). No recipe in this skill removes them by itself, and none
removes them by pattern.

**Git Bash on Windows.** Git Bash (MSYS) spells `/path/to/repos/x` as `/d/GITHUB/x`. The evidence, the
list and every overlap or inside test use **one** spelling: the Windows form `D:\...` (convert with
`cygpath -w`; `cygpath -u` for the other way), and two paths are compared only after both are
converted to the same form (check 16 does this, slashes and case). MSYS also rewrites arguments that
start with `/` into Windows paths; set `MSYS_NO_PATHCONV=1` for the session and quote every argument.
**With that variable set, `git -C` accepts only the Windows spelling** (`git -C '/path/to/repos/x'`;
`git -C /d/GITHUB/x` fails with "cannot change to", observed on Git for Windows); with it unset
both spellings work but any other argument that starts with `/` can be rewritten. So in Git Bash
keep `MSYS_NO_PATHCONV=1` and give every `-C` the `cygpath -w` form; the recipes in this skill that
use `"$REPO"`, `"$WT"` and `"$ROOT"` assume that. "No Git Bash" in this skill means one thing: no
**path deletion** runs in Git Bash (section 11.3), because MSYS path conversion can change which
path a delete names.

**Bundle**: only after every ref was created. Refuse an existing bundle path or one in Temp.
`git bundle create ABS --glob='<ns>/*'`, then `git bundle verify ABS`; record path, sha256, verify
result. Archive refs stay local; pushing them is a separate owner decision (section 13).

For each dirty worktree, take its section 8 fingerprint immediately before the snapshots and again
immediately after. If the two differ, the snapshots may not match the files: make them again.
Record that fingerprint (and the recipe) with the two snapshot refs; check 3 compares it with the
list.

**Outputs** in `preserve/`: `preserve-refs.tsv` (`kind, ref, sha, why, status, fingerprint`; the
fingerprint is filled for worktree snapshots, empty otherwise) and
`preserve-receipt.json` (`generated, repo, namespace, refs, created, snapshots, missing_objects,
snapshot_failures, bundle{path, sha256, verify}, verdict COMPLETE|INCOMPLETE`). COMPLETE only when
every planned ref is CREATED, no object is missing and the bundle verified.

## 7. Archives (copies and zips)

Two forms. Both refuse an existing destination (never overwrite), a destination or receipt in Temp,
and a destination, manifest or receipt that overlaps the source (links resolved): removing the
source must never be able to take the copy.

**Keep-set copy** (scope `keep-set`: only the listed files are archived). Input: `keepset.tsv` or a
list of relpaths; refuse the whole copy if any entry is absolute or has `..`. For each file: lstat
the source - a source that is a link is recorded `SRC-IS-LINK` and not copied through; hash the
source; if the destination entry exists and is a regular file with the same hash -> `SAME`,
otherwise `EXISTS` (failure); a destination entry that is a link, or whose path runs through a link
back into the source -> `LINKED-INTO-SOURCE` (failure, never SAME); else copy preserving mtime and
re-hash -> `OK` or `MISMATCH`. Manifest TSV: `sha256, bytes, class, relpath, status`. Receipt
`<manifest>.receipt.json`: `generated, src_root, dst_root, manifest, manifest_sha256, files,
copied_bytes, bad, scope: "keep-set", verdict VERIFIED|FAILED` and the note "Only the listed files
were copied. Everything else under src_root is NOT archived."

**Full zip** (scope `full`). The source must be a real folder, not a link. Refuse if the archive or
`<archive>.partial` exists, or the receipt exists. Walk without following links; record linked
folders and files in `links_not_stored`; any unreadable entry fails the zip. Write to `.partial`
(exclusive create), members in sorted order with `/` separators, hashing each source file before
storing. Record empty folders. Note files dated before 1980-01-02 (zip clamps them). Then reopen,
run a CRC test, and require every source file present with the same sha256. Only then rename
`.partial` to the final name. Receipt `<archive>.receipt.json`: `generated, source, archive, files,
bytes, archive_bytes, archive_sha256, links_not_stored, empty_dirs, verified_members,
pre_1980_timestamps_clamped, problems, scope: "full", members {relpath: sha256}, verdict
VERIFIED|LINKS-NOT-STORED|FAILED`. Each `links_not_stored` entry records `relpath, type (symlink,
junction, other reparse point), target`. A zip cannot restore a link, so a non-empty
`links_not_stored` makes the verdict `LINKS-NOT-STORED`, never `VERIFIED`, and checks 3 and 32-34
refuse the row. To go on, show the owner every link; they either have the links dealt with by hand
(as in check 9) and the zip re-made, or choose another way to preserve the folder.

Only the owner can waive hashing (for example re-downloadable model files); record their words in
`owner-decisions.md`.

**Secrets in archives.** The keep-set rule (section 4) takes `.env` and extension-less files, so a
keep-set copy or a full zip will carry `.env`, `.env.local`, key files (`*.pem`, `*.key`, `*.pfx`,
`*.p12`, `id_*`), token or credential files and similar. Before any copy or zip, list those entries
(by name and size only; never print their contents, and the manifest holds hashes only) and show the
list to the owner. The archive location must be at least as restricted as the source (same account
or tighter permissions; not a synced, shared or backed-up-to-cloud folder; never pushed or
attached). The owner decides, in words recorded in `owner-decisions.md`: archive them there, move
them to the owner's secret store by hand, or keep that folder (then it is not ARCHIVED). A row whose
secrets were excluded from the copy is not ARCHIVED: the exclusion leaves them unarchived (scope
`keep-set`), and removing the folder would destroy them.

## 8. Fingerprints

A fingerprint is what the owner reviewed. It is taken when the list is built and taken again, with
the **same recipe**, immediately before acting on the row; any difference skips the row. Record the
exact recipe (command) in the list header.

**dir** (and the folder part of a worktree): walk without following links and write one line per
entry, sorted bytewise:
`D<TAB>rel<TAB>mtime_ns<TAB>mode`, `F<TAB>rel<TAB>size<TAB>mtime_ns<TAB>mode`, `L<TAB>rel<TAB>target`
where `mode` is the permission bits on POSIX (`%m`) and the attribute flags on Windows - so a change
of the executable bit alone, which leaves size and mtime unchanged, changes the fingerprint. Save the
lines as `<list>.manifests/<row>.txt`. Fingerprint string:
`bytes=<total> files=<count> newest=<newest mtime, seconds> entries=<first 16 hex of sha256 of the
manifest>`. Any recipe that captures type, relpath, size, mtime, mode and link target for every
entry will do; the two below lay lines out slightly differently, so name the one you used in the list
header and use only that one for every re-check. Recipes:

```bash
# POSIX. -printf is a GNU findutils extension: BSD/macOS find fails, so refuse there (fail closed).
set -euo pipefail
find --version 2>/dev/null | head -n1 | grep -q 'GNU findutils' \
  || { echo "REFUSED: GNU find required (-printf); on macOS use gfind"; exit 1; }
ROOT=/abs/row            # no trailing slash; never -L below
find "$ROOT" -mindepth 1 -printf '%y\t%P\t%s\t%T@\t%m\t%l\t%n\n' | LC_ALL=C sort > "$MANIFEST"
sha256sum "$MANIFEST"
# longest member path, for the list's delete_form (section 15): declare `extended` at 250 or more
awk -F'\t' -v rl="${#ROOT}" 'BEGIN{m=rl} {l=rl+1+length($2); if(l>m)m=l} END{print m}' "$MANIFEST"
```

```powershell
# PowerShell 7+ (does not enter links without -FollowSymlink); -ErrorAction Stop = unreadable fails.
$root = [IO.Path]::GetFullPath('D:\abs\row').TrimEnd('\', '/')   # a trailing backslash would shift Substring by one
if ($root.Length -le 3) { throw 'REFUSED: root of a drive' }
$fsutil = (Get-Command fsutil.exe -CommandType Application).Source      # throws if absent: fail closed
$lines = @(Get-ChildItem -LiteralPath $root -Recurse -Force -ErrorAction Stop | ForEach-Object {
  if (-not $_.FullName.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase)) { throw "outside root: $($_.FullName)" }
  $rel = $_.FullName.Substring($root.Length + 1)
  if ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) {          # symlink, junction, mount point, placeholder
    $t = $_.LinkTarget; if ([string]::IsNullOrEmpty($t)) { $t = '?UNKNOWN' }   # an unknown target is refused by check 11
    "L`t$rel`t$t" }
  elseif ($_.PSIsContainer) { "D`t$rel`t$($_.LastWriteTimeUtc.Ticks)`t$([int]$_.Attributes)" }
  else {
    # a hardlinked file is a regular file: keep size, mtime, mode and the link count. PowerShell 7 reports
    # LinkType 'HardLink' for a file with more than one link, but its .Target is empty, so the count
    # comes from fsutil (one output line per link). If the count cannot be read the row is refused.
    $n = 1
    if ($_.LinkType -eq 'HardLink') {
      $ll = @(& $fsutil hardlink list $_.FullName | Where-Object { $_ -and $_.Trim() })
      if ($LASTEXITCODE -ne 0 -or $ll.Count -lt 2) { throw "nlink unknown: $($_.FullName)" }
      $n = $ll.Count
    }
    "F`t$rel`t$($_.Length)`t$($_.LastWriteTimeUtc.Ticks)`t$([int]$_.Attributes)`tnlink=$n" } })
# @(...) keeps an empty folder an empty array; [Array]::Sort($null, ...) would throw
if ($lines.Count -gt 1) { [Array]::Sort($lines, [StringComparer]::Ordinal) }
$text = if ($lines.Count -gt 0) { ($lines -join "`n") + "`n" } else { '' }
[IO.File]::WriteAllText($manifest, $text)          # $manifest: absolute path, outside the row
(Get-FileHash -Algorithm SHA256 -LiteralPath $manifest).Hash
# longest member path, for delete_form (section 15): declare `extended` at 250 or more
$longest = $root.Length
foreach ($l in $lines) { $len = $root.Length + 1 + $l.Split("`t")[1].Length; if ($len -gt $longest) { $longest = $len } }
$longest
```

Both recipes add the link count (`%n` / `nlink=`) to every entry: a file whose count changes (a
hardlink created or removed elsewhere) changes the fingerprint, and check 11 and the hardlink-aware
size (section 4) rely on it. The PowerShell recipe reads the count with `fsutil hardlink list` (no
elevation needed; one line per link; a non-zero exit refuses the row) and only for files that
PowerShell reports as `LinkType` `HardLink`. That property was observed on PowerShell 7.6.9 to be set
exactly when a file has more than one link. On a PowerShell build where a freshly made hardlink pair
does not show `LinkType` `HardLink`, this recipe cannot see links: call `fsutil hardlink list` for
every file instead, or refuse the row.

`bytes` is the sum of the sizes of the `F` lines and `files` the number of `F` lines (folders and
links are not counted); a hardlinked file counts its size once per link. Section 4's `files.tsv`
uses the same two definitions, which is what lets check 3 compare a scan with a fingerprint.

An empty folder gives an empty manifest and the fingerprint
`bytes=0 files=0 ... entries=<sha256 of the empty string, first 16 hex>`. **EMPTY** is one definition
everywhere (checks 3 and 14): `files=0` and **no entry of any kind** (no file, no folder, no link) in
the manifest; for a file row, `bytes=0`.

**worktree**: the dir fingerprint plus
`head=<sha12> dirty=<n> ignored=<n> index=<16 hex>[ BUSY:<markers>]`:
- `dirty` / `ignored`: from `git -C WT status --porcelain=v1 --untracked-files=normal
  --ignored=matching` (lines not starting `!!` / lines starting `!!`);
- `index`: first 16 hex of sha256 of `git -C WT ls-files --stage -z` (mode, blob, stage, path of every
  entry). A linked worktree's index lives outside its folder, so the dir walk cannot see a re-stage;
  this field can;
- BUSY: any of `rebase-merge`, `rebase-apply`, `MERGE_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`,
  `BISECT_LOG`, `sequencer`, `locked` exists at `git -C WT rev-parse --git-path <name>`, or status or
  ls-files failed.

**file**: `bytes=<n> mtime=<mtime_ns> mode=<mode> sha256=<hex>`.

**branch**: `sha=<full sha>` of `refs/heads/NAME`. **remote-branch**: `sha=<full sha>` of
`refs/remotes/REMOTE/NAME` and, at both times, the same sha from `git ls-remote REMOTE
refs/heads/NAME` (no fetch).

## 9. Row checks (when the list is built, and again before each row is acted on)

A row is listed only when every check passes; a failed row goes to `<list>.refused.tsv`
(`path, kind, verdict, reason`) and is shown to the owner too.

**All rows**
1. kind is one of `dir, file, worktree, branch, remote-branch`.
2. verdict is one of `ABSORBED, SUPERSEDED, EMPTY, REGENERABLE, ARCHIVED`.
3. evidence is `FILE` or `FILE ; note`; FILE exists and is a regular file (a relative FILE resolves
   against the candidates file's folder); a JSON FILE parses, and if it has a `verdict` it is
   `ABSORBED` or `VERIFIED`. No evidence -> refused.
   **Evidence must be about the state being listed.** What "the fingerprint matches" means depends
   on the verdict, because only ABSORBED has an absorption JSON:
   - **ABSORBED worktree or branch**: the `state.fingerprint` in the absorption JSON must equal the
     fingerprint taken for this list with the same recipe (for a branch the proved sha must equal
     the reviewed sha).
   - **SUPERSEDED any kind**: the diff-to-the-newer-variant record (`absorb/<label>-superseded.txt`)
     must carry the `state.fingerprint` (or `sha=` for a branch) of the item it describes, taken with
     the same recipe, and name the surviving variant; no fingerprint in it, or a different one ->
     `CHANGED-SINCE-PROOF`. A SUPERSEDED dir or file row also needs the archive proof of checks
     32-34.
   - **EMPTY dir or file**: the list fingerprint itself is the proof, and **EMPTY** has one
     definition (here, in check 14 and in section 8): `files=0` and no entry of any kind (no file,
     no folder, no link) in the manifest; for a file row, `bytes=0`. The scan or `lstat` behind the
     evidence must be dated within the list's build (a folder that gained one file since is
     `CHANGED-SINCE-PROOF`). A worktree or branch is never EMPTY on the strength of this alone: it
     needs ABSORBED.
   - **REGENERABLE dir**: the scan's figures for **this row** must equal the list fingerprint's
     `bytes=` and `files=`; a difference means the scan is stale -> rescan, rebuild. "This row's
     figures" has one definition (also check 15): for a row that is a whole scanned folder, the
     `summary.json` totals (`bytes`, `files`); for a **sub-folder** of a scanned folder (for example
     `scratch/run-0412` inside a scan of the repo), the **sum over `files.tsv`** of the rows whose
     `relpath` is the sub-folder's relpath plus `/` as a prefix (`bytes` summed, `files` counted;
     the recipe is in section 4, "Figures for a sub-folder").
     The summary totals of the parent say nothing about a sub-folder and are never used for it. The
     evidence note names the prefix (`prefix=scratch/run-0412`), so the comparison is repeatable.
     `files.tsv` and the fingerprint use the same definitions of `bytes` and `files` (section 8).
   - **ARCHIVED**: the receipt, manifest and archive are bound by checks 32-34, which re-hash the
     folder as it is now; that replaces a fingerprint comparison, and the list fingerprint is still
     recorded for the deletion-time check (section 11.3).
   For a **dirty** worktree (list fingerprint without ` dirty=0 `), whatever its verdict, the
   fingerprint recorded with its phase-0 snapshots (section 6) must equal the list's too, and a
   dirty worktree with no snapshots is refused (`NOT-PRESERVED`). A clean worktree has no snapshots
   (section 6 makes them only for dirty ones), so only its verdict's evidence is compared. Any
   difference -> `CHANGED-SINCE-PROOF`: prove it and preserve it again, then rebuild the row.
   Because the deletion-time fingerprint must equal the list's (section 11.3), the chain proof ->
   list -> deletion covers one unchanged state.

**Path rows** (dir, file, worktree)
4. the path passes the literal-path test (section 1).
5. it is not, and does not contain, the home folder or the primary checkout.
6. it is not inside and does not contain any protected prefix: `~/.claude`, `~/.codex`, the primary's
   `.git` and `.claude/worktrees`, IDE workspaces, harness worktree folders, custody copies, and every
   path the owner marked off-limits.
7. **no two path rows overlap**; list the outer folder only.
8. **no preserved artifact lies inside any path row of the same list** (links resolved): every
   archive, copy, manifest and receipt that any ARCHIVED row relies on, every evidence file, the
   list itself, its approval and logs, the bundle and the evidence folder. Otherwise deleting one row
   could take another row's only backup.
9. the row is not itself a link or junction (links are removed by hand, with the owner).

**dir and worktree rows**
10. exists and is a folder now (missing -> `missing now`).
11. no link inside points outside the row or to an unknown target; no entry is on another filesystem
    (POSIX `st_dev`; on Windows mount points are reparse points); no folder inside is unreadable.
12. holds no `.git` other than a worktree's own top-level one (nested repo or worktree), and contains
    no registered worktree. A `dir` row must not itself be a registered worktree.
13. holds no handoff or planning file (`next-session.md`, `task_plan.md`, `progress.md`,
    `findings.md`, `CLAUDE.md`, `AGENTS.md`, `MEMORY.md`, `plan.md`, names starting `handoff` or
    ending `.handoff.md`, session logs, receipts) unless the verdict is ARCHIVED; for a worktree, files
    git tracks are excused (they live in history).
14. `EMPTY` holds no entry of any kind (no file, no folder, no link): `files=0` and an empty manifest.
    This is the same definition as in check 3 and section 8; a folder that holds only empty
    sub-folders is not EMPTY.
15. `REGENERABLE` dir rows: the scan (section 4) of this row shows `keep_bytes = 0` **and** no file
    with an evidence or source extension (columns `ext_evidence_files` and `ext_source_files` of
    `entries.tsv`, which count by extension even under a strong bulk folder such as `scratch`, where
    the keep-set rule would skip them) **and** no scan error. Otherwise the row is `REFUSED`
    (`HAS-KEEP-SET`) and the folder is ARCHIVED (keep-set copy) instead - or the owner's words in an
    `# ANSWERED:` line name this exact row and say those files are regenerable. A row's figures come
    from its own `entries.tsv` line when the row is a whole entry, and for a **sub-folder** of an entry
    from `files.tsv` summed over the sub-folder's relpath prefix (the rule of check 3: `bytes`,
    `files`, `keep_bytes`, and `ext_files`, the number of files with an evidence or source
    extension, all from the section 4 recipe over `files.tsv`; a sub-folder with `keep_bytes` or
    `ext_files` above 0 is refused).

**worktree rows**
16. the path is in `git worktree list --porcelain` of the repo, and `git -C P rev-parse
    --show-toplevel` equals P (otherwise git walked up to a parent repo). **Compare normalised
    paths, never raw strings**: git prints forward slashes and the case it stored (`/path/to/repos/x`),
    while the row path is the Windows spelling the owner reviewed (`/path/to/repos/X`); a raw compare
    would refuse a good row, or, worse, be "fixed" by loosening it. Normalise **both** sides the
    same way: `\` to `/`, trailing `/` removed, and on Windows (where paths are case-insensitive)
    fold the case; on Linux and macOS the case is kept. No further resolution is attempted (a `subst`
    drive, an 8.3 short name or a junction in the path makes the two differ), and a difference after
    normalising is a refusal, which is the safe direction. A `git` failure inside the recipe (a path
    that is no longer a repository) is a refusal too. The primary checkout is also in the worktree
    list, so this check alone does not exclude it; check 5 does.

        # bash ($P the row path, $REPO the repo; under Git Bash on Windows both in the Windows spelling)
        norm() { local s=$1
                 if command -v cygpath >/dev/null 2>&1; then s=$(cygpath -m -- "$s"); fi   # Git Bash: D:/x
                 s=${s//\\//}; s=${s%/}
                 case $(uname -s) in MINGW*|MSYS*|CYGWIN*) s=${s,,} ;; esac
                 printf '%s' "$s"; }
        np=$(norm "$P"); top=$(norm "$(git -C "$P" rev-parse --show-toplevel)")
        found=no
        while IFS= read -r line; do
          [[ $line == 'worktree '* ]] || continue
          [ "$(norm "${line#worktree }")" = "$np" ] && found=yes
        done < <(git -C "$REPO" worktree list --porcelain)
        [ "$found" = yes ] && [ "$top" = "$np" ] || { echo "REFUSED NOT-A-WORKTREE-ROOT"; exit 1; }

        # PowerShell 7 (Invoke-GitChecked, section 1)
        function ConvertTo-NormPath([string]$s) { $s.Replace('\', '/').TrimEnd('/') }
        $cmp = if ($IsWindows) { [StringComparison]::OrdinalIgnoreCase } else { [StringComparison]::Ordinal }
        $np  = ConvertTo-NormPath $p
        $top = ConvertTo-NormPath (Invoke-GitChecked -C $p rev-parse --show-toplevel)
        $found = @(Invoke-GitChecked -C $repo worktree list --porcelain |
                   Where-Object { $_.StartsWith('worktree ') } |
                   Where-Object { [string]::Equals((ConvertTo-NormPath $_.Substring(9)), $np, $cmp) }).Count -gt 0
        if (-not ($found -and [string]::Equals($top, $np, $cmp))) { throw 'REFUSED NOT-A-WORKTREE-ROOT' }
17. not BUSY (section 8).
18. `ignored=0` unless the verdict is ARCHIVED: `git worktree remove` deletes ignored files silently,
    even without `--force`. Scan them and archive what is not regenerable first.
19. nothing in live use: no editor, server, terminal or agent session with its cwd inside.
20. **an archive ref holds the worktree's current HEAD, every worktree row, detached or not.** Read
    the HEAD now and list the refs under the archive **prefix** `refs/archive/` (with the trailing
    slash). Archive refs are nested (`refs/archive/YYYYMMDD/worktree/NAME-sha8`), and
    `for-each-ref`'s `*` does not cross a `/`: the pattern `'refs/archive/*'` matches only refs one
    level down and lists nothing here, which would refuse every row, while the prefix `refs/archive/`
    lists them all and does not match a sibling such as `refs/archive-other/`. Require a line whose
    full 40/64-hex objectname equals the HEAD (a ref of `preserve-refs.tsv` with status `CREATED`,
    compared as whole strings, not prefixes). Otherwise `REFUSED` (`HEAD-NOT-ARCHIVED`):
    the worktree moved on since phase 0 (or was never parked); park the new HEAD (section 6), rebuild.

        # bash ($P the worktree, $REPO the repo, both in the Windows spelling under Git Bash)
        HEAD_SHA=$(git -C "$P" rev-parse --verify HEAD)
        [[ $HEAD_SHA =~ ^[0-9a-f]{40}([0-9a-f]{24})?$ ]] || { echo "REFUSED BAD-OID"; exit 1; }
        git -C "$REPO" for-each-ref --format='%(objectname) %(refname)' refs/archive/ \
          | awk -v h="$HEAD_SHA" '$1 == h { f = 1 } END { exit !f }' \
          || { echo "REFUSED HEAD-NOT-ARCHIVED"; exit 1; }

        # PowerShell 7 (Invoke-GitChecked, section 1)
        $headSha = Invoke-GitChecked -C $p rev-parse --verify HEAD
        if ($headSha -cnotmatch '^[0-9a-f]{40}([0-9a-f]{24})?\z') { throw 'REFUSED BAD-OID' }
        $hit = @(Invoke-GitChecked -C $repo for-each-ref --format='%(objectname) %(refname)' refs/archive/ |
                 Where-Object { $_.Split(' ')[0] -ceq $headSha })
        if ($hit.Count -lt 1) { throw 'REFUSED HEAD-NOT-ARCHIVED' }

    A **detached HEAD** worktree needs this most: its commits may be on no branch, and
    `git worktree remove` takes the worktree's own HEAD reflog with it, so after the remove nothing
    names them. If `git -C P rev-parse --verify HEAD` fails, or `merge-base --is-ancestor HEAD TARGET`
    errors, the row is refused. An ancestor-of-target HEAD still needs its ref: it is cheap and the
    list is then uniform.

**file rows**
21. exists and is a regular file; not a handoff or planning file whatever the verdict; `EMPTY` is
    0 bytes.

**branch and remote-branch rows**
22. a PR inventory exists and is complete (`prs.tsv` with a `head` column and no `prs.FAILED.txt`),
    or the owner's words that branch rows need no PR check are recorded.
23. **the inventory is fresh and exact, and it includes the upstream of every fork.** `prs.tsv`
    records `queried_at` (UTC) per repo, comes from `gh pr list --repo OWNER/NAME` with OWNER/NAME
    resolved from the remote's URL by the strict anchored match of section 3, and covers **every
    remote that has a branch row** (every remote of the repo for local branch rows). **A pull
    request from a fork lives in the repository it targets, not in the fork**, so the fork's own
    list never shows it, and deleting the fork's branch closes it. For each remote, section 3
    asks `gh api repos/OWNER/NAME` whether it is a fork and, if it is, queries its `parent` (and its
    `source`, the root of the fork network, when that differs) for open PRs whose head is a branch
    of that name (`--head=NAME`, a branch name only, no `OWNER:` prefix) and for open PRs whose base
    is (`--base=NAME`). Those answers are part of
    the inventory (`inventory/prs.REMOTE.up.UPSTREAM.tsv`). The refusals, all fail-closed:
    - a remote whose URL does not resolve to a `github.com` OWNER/NAME (another host, GitHub
      Enterprise, a malformed URL, embedded credentials) makes its remote-branch rows `REFUSED`
      (`PR-STATE-UNKNOWN`), and so are all local branch rows (a local branch can be the head or base
      of a PR in any remote of the repo): a GitHub Enterprise host is accepted only by an owner
      `# ANSWERED:` line that names the host;
    - a remote whose fork status or parent could not be read (`gh api` failed, or `fork` is true
      with no readable parent) is `PR-STATE-UNKNOWN` as well (the inventory records `FORK-UNRESOLVED`);
    - a NAME that is the `head` of an open PR in the remote's repo **or in any of its upstreams** is
      refused by check 25. The upstream query is per branch name, so a sibling fork's PR whose head
      has the same name is also counted: this errs on the side of refusing.
    Before any branch or remote-branch row is acted on (the dry run, then 11.3 step 2) the query is
    repeated, for the repo **and its upstreams**, if the last one is more than **15 minutes** old; a
    remote-branch row is never acted on from an inventory older than 15 minutes. The re-query is
    written to `inventory/prs.recheck-<time>.tsv` and compared with `prs.tsv`; if it fails, times out
    or is truncated (section 3), if any open PR has this row's NAME as `head` or `base` and is not in
    the listed inventory, or if a listed PR's head, head_sha or base changed, the row is `REFUSED`
    (`PR-INVENTORY-STALE`). Fail closed: no fresh answer, no branch deletion.
24. `git check-ref-format "refs/heads/NAME"` passes; NAME does not start with `-`; NAME and REMOTE
    match `^[A-Za-z0-9._/@+-]+$` and REMOTE does not start with `-` (anything else, shell
    metacharacters included, is `REFUSED` and left to the owner, who handles it by hand); NAME is
    not the target; NAME is not an owner-protected ref.
25. NAME is not the `head` of an open PR (deleting it closes the PR), in the remote's repo **or in
    any upstream of it** (check 23: a fork's PR is listed in the upstream). The upstream answers
    are per head name, so a same-named head in some other fork counts too and refuses the row;
    that is intended. A row of a remote whose inventory is `UNRESOLVED` or `FORK-UNRESOLVED` is
    `REFUSED` (`PR-STATE-UNKNOWN`) before this comparison is made.
26. **NAME is not the `base` (`baseRefName`) of any open PR**, in any repo of check 23 (the
    remote's repo and its upstreams, the latter through the per-name `--base` query of section 3) -
    for a local branch row and a remote-branch row alike (`prs.tsv` records `base`). Deleting a branch that
    other PRs are stacked on closes them, often unreopenably. Such a row is `REFUSED`
    (`STACKED-PR-BASE`) unless one of: (a) every stacked PR was **retargeted first** (to the target
    or another surviving branch, by the owner's words for that action), the inventory re-queried,
    and the list rebuilt - the fresh `prs.tsv` then has no PR with `base = NAME`; or (b) an
    `# ANSWERED:` line in the list header names each stacked PR by number and says the owner accepts
    its closure by this deletion, and the show (10.3) prints those numbers with the row. "Retarget
    first" is this row check, not a remark: a row that fails it is never listed.
27. a local branch is not checked out in any worktree - **even in a worktree that is itself a row of
    this list** (the worktree is removed in the same run, but the check is made against the state
    when the list is built; list the branch on the next list, after the worktree is gone).
28. the ref exists now (`git rev-parse --verify -q`).
29. some **other local** ref holds the sha (`git for-each-ref --contains SHA`, excluding the row's own
    ref, `refs/remotes/*` and `refs/stash`); a ref under the `refs/archive/` prefix counts, nested
    ones included (`refs/archive/YYYYMMDD/branch/NAME-sha8`; the pattern `refs/archive/*` would
    miss them, see check 20). Park it (section 6) first.
30. **the reviewed sha is a usable pin**: `REVIEWED_SHA` (also the lease's expected value) is a full
    40- or 64-hex object id of the repo's object format, not all zeros, not empty. Tested at build
    time and again, by the recipe in section 11.3, immediately before the command; anything else
    -> `REFUSED` (`BAD-OID`).
31. remote-branch: the remote is the one the owner named; the ls-remote sha equals the reviewed sha
    and passes check 30.

**ARCHIVED rows, and SUPERSEDED dir and file rows** (which need the same archive proof, in addition
to their diff record; a SUPERSEDED row's `receipt=<path>` note names the receipt)
32. the evidence is a VERIFIED receipt (section 7) whose `source` / `src_root` is exactly this path;
    its copy still exists; the copy, manifest and receipt do not overlap the row (links resolved).
    "The diff to the newer variant is recorded" is not an archive: without a VERIFIED receipt a
    SUPERSEDED dir or file row is refused (`NO-ARCHIVE-PROOF`).
33. the archive still matches the folder **as it is now** (re-hashed, so large rows take time):
    - zip: the archive's sha256 equals `archive_sha256`; `links_not_stored` is empty; walking the
      row without following links, every current file is a member with the same hash and no link
      is found (an added or changed file, or any link, refuses the row);
    - keep-set: the manifest's sha256 equals `manifest_sha256`; every row is `OK`/`SAME`; every copy
      still hashes right and is not a link into the source; every listed source file that still
      exists still has its manifest hash (else the copy is stale).
34. show the archive scope with the row: `keep-set only (N files; everything else NOT archived)` or
    `full (N files)`.

## 10. Reviewed list and approval

### 10.1 List file
`phaseN-list.tsv`. Comment lines first:
- `# NOT APPROVED. NOTHING DELETED. Review every row; approval is bound to this file's sha256.`
- `# built <time>; repo <abs>; target <name>; PR inventory <abs path or "none: owner ruled ...">;
  protect file <abs> sha256 <hex>; evidence root <abs>; fingerprint recipe <command>`
- `# N rows; <total size>; refused M (see phaseN-list.tsv.refused.tsv)`
- one line per question: `# ANSWERED: <question> -> <owner's words>` or `# OPEN QUESTION: <question>`.
Header and rows: `path, kind, verdict, bytes, keep_bytes, files, newest_mtime, delete_form,
fingerprint, evidence`.
- `keep_bytes`: for a `dir` row, the scan's keep-set bytes inside it (section 4; a REGENERABLE row
  must show `0`, check 15); `-` for other kinds.
- `delete_form`: `plain` or `extended` for dir, file and worktree rows (section 15, long paths);
  `-` for branch rows.
- For a branch or remote-branch row the `path` column holds the branch name (`remote/name` for a
  remote-branch row) and the fingerprint is `sha=<full sha>`.
- A SUPERSEDED dir or file row names its archive receipt in the evidence note as `receipt=<path>`
  (checks 32-34).

### 10.2 Any edit voids it
The list's sha256 (`sha256sum` / `Get-FileHash`) is computed after it is written and recorded in the
receipt. Any change to the list, the protect file or the PR inventory afterwards means a rebuild, a
new show and a new yes. Never hand-edit a shown list. The 15-minute PR re-query of check 23 does
not touch the listed inventory: it is written to its own file (`inventory/prs.recheck-<time>.tsv`)
and compared with it; a difference refuses the affected rows, it never rewrites `prs.tsv`.

### 10.3 Show
Paste to the owner: every comment line, **every** row (`kind verdict size keep_bytes delete_form
path`, with the archive scope under ARCHIVED rows; for a REGENERABLE row the `keep_bytes` figure, so
the owner sees "nothing to keep" or the amount at stake; for a branch row any stacked PR numbers
the owner named, check 26), the refused rows with reasons, then `COUNT N   TOTAL X   LIST sha256 H`
and the reply that approves exactly this list: `Yes, all N`. No sample, no head/tail, no summary in
place of rows.

### 10.4 Approval record
Accept only a reply matching `^\s*yes,?\s+all\s+(\d+)\s*[.!]?\s*$` (case-insensitive) whose number
is the row count. Refuse "yes", "go ahead", "No, keep all N", "Yes, all N-1", "yes all N except X":
an exception goes back into the candidates, then a new build, show and yes. Refuse while any
`OPEN QUESTION` line remains. Write `phaseN-list.tsv.approval.json`:
`list, list_sha256, rows, total_bytes, quote (verbatim), by, approved_at, max_age_hours (0 < h <= 24),
consumed_at: null`, and append the approval to `owner-decisions.md`.

The approval is valid only while: the list's current sha256 and row count equal the record; it has
never been consumed; `approved_at` is no more than `max_age_hours` old (and not more than 5 minutes in
the future). It covers exactly one apply.

## 11. Deletion

### 11.1 Dry run first
Re-run every row check (section 9) and fingerprint (section 8) with the build-time settings and write
`phaseN-list.tsv.dry-run.tsv` (`row, kind, path, action, result, detail`) with, per row, `WOULD-RUN`
and the exact command (for a path row in its declared `delete_form`, for a branch row after the oid
test), or `REFUSED` / `SKIP-CHANGED` / `ALREADY-GONE`. For branch and remote-branch rows the PR
re-query of check 23 runs now too. Read it. A dry run does not
consume the approval. Anything not `WOULD-RUN` goes back to the owner.

### 11.2 Before the first row
Check the approval (10.4). Then set `consumed_at` in the approval record **before touching any row**,
whatever happens next. Record free space for each drive holding a path row. Set the working
directory outside every row.

### 11.3 Per row, in order
Order: worktrees, dirs, files, local branches, remote branches (remote only on the owner's words for
remote deletes), each in list order. One row at a time, never in parallel, no error suppression.
1. a path row containing the current working directory -> `REFUSED`.
2. re-run section 9 (for a branch or remote-branch row that includes the PR re-query of check 23,
   no more than 15 minutes old); `missing now` alone on a path row -> `ALREADY-GONE`; any other
   reason -> `REFUSED`.
3. re-take the fingerprint with the recorded recipe; any difference -> `SKIP-CHANGED` with both
   values.
4. act with the literal path, exactly one of:
   - worktree: `git -C REPO worktree remove [--force] "PATH"`, `--force` only if the reviewed
     fingerprint was already dirty (no ` dirty=0 `); check 20 (an archive ref holds the worktree's
     current HEAD) has just passed;
   - dir: **GNU rm only on POSIX**: `rm -rf --one-file-system -- "PATH"` (GNU rm never follows links
     inside the tree). `--one-file-system` is a GNU extension, so run `rm --version 2>&1 | head -n1 |
     grep -q 'GNU coreutils'` first; if it fails (BSD or macOS rm, BusyBox) the row is `REFUSED`
     (`NO-ONE-FILE-SYSTEM`) - there is no plain `rm -rf` fallback - and goes back to the owner, who
     may run it with GNU coreutils. On Windows act only through PowerShell 7+ `Remove-Item
     -LiteralPath "PATH" -Recurse -Force` (never `cmd /c rd` or `del`: cmd expands `%NAME%` inside
     quotes, so `D:\runs\%USERNAME%` would delete `D:\runs\alice`; see section 1, Arguments; and not
     Git Bash `rm` either: it knows nothing of junctions or `\\?\`). Check 11 of section 9 already proved no
     link inside leads out. Never Windows PowerShell 5.1 for a tree that holds links. Use the
     path exactly in the row's declared `delete_form` (`plain`, or `extended` = the same path with
     `\\?\` in front, section 15); never switch form on the day;
   - file: `rm -f -- "PATH"` / `Remove-Item -LiteralPath "PATH" -Force` (declared `delete_form`
     applies); a read-only attribute is cleared on that one file, then retried once;
   - branch: first the oid test below, then `git -C "$REPO" update-ref -d "refs/heads/$NAME"
     "$REVIEWED_SHA"` (fails if it moved; never `branch -D`);
   - remote-branch: first the oid test below, then `git -C "$REPO" push
     "--force-with-lease=refs/heads/$NAME:$REVIEWED_SHA" "$REMOTE" ":refs/heads/$NAME"` (fails if
     the remote moved; never `push --delete` without the lease).
   Every dynamic argument is quoted as shown (section 1, Arguments), and check 24's character rule
   has passed for this row just now.

   **Oid test (check 30), run immediately before every branch and remote-branch command, for both
   `REVIEWED_SHA` and the lease's expected value (the same value):** it must be a full object id of
   the repo's object format - exactly 40 lowercase hex digits for a SHA-1 repo, exactly 64 for a
   SHA-256 repo (`git -C "$REPO" rev-parse --show-object-format`) - and not all zeros and not empty.
   Anything else -> `REFUSED` (`BAD-OID`), nothing is run. Why: the pin is the only thing that makes
   these commands conditional. An empty or all-zero old value on `update-ref -d` is not a valid pin;
   depending on the git version it is read as "no check", so the ref is deleted whatever it now
   points to. An empty value after the colon of `--force-with-lease` means "the ref must not exist",
   and omitting the value falls back to the local remote-tracking ref instead of the reviewed sha.
   An empty variable is also silently **dropped** as an argument by Windows PowerShell 5.1 (and by
   PowerShell 7 with `$PSNativeCommandArgumentPassing = 'Legacy'`), so `update-ref -d REF $empty` runs
   as `update-ref -d REF`: an unpinned delete. Test the value, never rely on git to reject it.

   ```bash
   set -euo pipefail
   fmt=$(git -C "$REPO" rev-parse --show-object-format)          # sha1 | sha256
   case "$fmt" in sha1) n=40 ;; sha256) n=64 ;; *) echo "REFUSED BAD-OID: format '$fmt'"; exit 1 ;; esac
   re="^[0-9a-f]{$n}\$"
   [[ "$REVIEWED_SHA" =~ $re ]]   || { echo "REFUSED BAD-OID: not a full $n-hex oid"; exit 1; }
   [[ "$REVIEWED_SHA" =~ ^0+$ ]]  && { echo "REFUSED BAD-OID: all zeros"; exit 1; }
   # only now: git -C "$REPO" update-ref -d "refs/heads/$NAME" "$REVIEWED_SHA"
   ```

   ```powershell
   # PowerShell 7+ (Invoke-GitChecked, section 1: it throws on a non-zero exit; the test itself also
   # holds in 5.1, where it runs before an empty value could be dropped as an argument)
   $fmt = Invoke-GitChecked -C $repo rev-parse --show-object-format
   $n = switch -CaseSensitive ($fmt) { 'sha1' { 40 } 'sha256' { 64 } default { throw "REFUSED BAD-OID: format '$fmt'" } }
   if ($null -eq $reviewedSha -or $reviewedSha -cnotmatch "^[0-9a-f]{$n}\z" -or $reviewedSha -cmatch '^0+\z') {
     throw 'REFUSED BAD-OID' }
   # only now: Invoke-GitChecked -C $repo update-ref -d "refs/heads/$name" $reviewedSha
   ```
5. confirm: path rows - the literal path no longer exists (lstat); branch - `git -C "$REPO"
   rev-parse --verify -q "refs/heads/$NAME"` fails; remote-branch - `git -C "$REPO" ls-remote
   "$REMOTE" "refs/heads/$NAME"` returns nothing. Result `gone` or `STILL-PRESENT`.
6. log `row, kind, path, exit=<code>, result, command | output` to `phaseN-list.tsv.delete-log.tsv`
   and append a JSON line to `phaseN-list.tsv.history.jsonl`: `at, row, kind, path, fingerprint,
   command, exit, result, verdict, evidence` (branch shas are there, so `git update-ref "refs/heads/$NAME"
   "$SHA"` recreates one).

A failure stops that row; it is never retried with `--force`, a wider target, another command or
another `delete_form`. `REFUSED`, `SKIP-CHANGED`, `FAILED-LONG-PATH` and `STILL-PRESENT` rows go back
to the owner; rows still to do go into a new list with a new show and a new yes.

**After a partial delete** (a recursive remove of a dir or worktree that failed part-way: the exit
code is non-zero and the path is still there, but some of it is gone): stop that row, do not retry,
do not "finish" it with another command. Log the exit code and the exact error text, then tell the
owner at once, in those words: partially deleted, what remains is unreviewed. Write a read-only
listing of what is left to `<list>.partial/<row>-remaining.tsv` (a section 8 manifest, no
following of links) and keep the archive that the row relied on. The remainder is a new row on a new
list: new fingerprint, all section 9 checks again, new show, new yes. An ARCHIVED verdict survives
only if checks 32-34 still pass for the remainder (a subset of archived files with unchanged hashes
passes); otherwise the remainder is `NOT-PROVEN` and the owner decides.

### 11.4 After the last row
If any worktree row was processed, run `git -C REPO worktree prune --dry-run -v` and log its output
(never a real prune without its own list). Record free space again per drive and the observed change,
noting it includes any concurrent activity. Append a free-space line to the history. The phase is
complete only when every row is `gone` or `ALREADY-GONE`.

## 12. Receipts

Per phase, fill `templates/phase-receipt.md`: list path and sha256, approval quote and who, rows gone
versus listed, every non-gone row with its reason, logical bytes removed (hardlink-aware) versus
observed free space, delete log and history paths, prune dry-run output, the preservation the phase
relied on (paths and hashes), `scratch/` folders left (path and size; removable only through a new
list), and references repointed. Report plainly: done and verified, done but unverified, skipped and
why, unknown.

## 13. Gotcha checklist (tick each in MERGE-PLAN.md)

Inspection
- [ ] Every registered worktree, plus stray folders that look like worktrees but are not registered.
- [ ] Untracked AND ignored files per worktree (`git status --porcelain --ignored`).
- [ ] Stashes and dangling commits (`git fsck --unreachable --no-reflogs`) listed as at-risk work.
- [ ] Each branch judged by its own delta vs merge-base; parallel variants of the same change found.
- [ ] Reparse points (junctions/symlinks) in every candidate folder, with targets.
- [ ] Hardlinks counted once in sizes; logical vs allocated vs observed free space kept apart.
- [ ] Live use: editors, servers, terminals, other agent sessions with cwd inside a target.
- [ ] Owner rulings (keep-all, protected paths, off-limits folders) found and recorded.
- [ ] Handoff/memory/notes references to candidate paths found (to repoint later).
- [ ] Index files hashed before and after the inventory; unchanged.

Merging and landing
- [ ] Open PRs whose head would become an ancestor of the new target tip (auto-MERGED on push).
- [ ] Stacked PRs whose base branch will be deleted (auto-CLOSED, often not reopenable): no branch or
      remote-branch row is the `base` of ANY open PR (check 26) unless the PRs were retargeted first
      and the list rebuilt, or the owner named each PR number in an `# ANSWERED:` line.
- [ ] PR inventory queried per repo with `gh pr list --repo OWNER/NAME`, for every remote with branch
      rows, and re-queried within 15 minutes before any remote delete; stale means refuse (check 23).
- [ ] Pushes that start CI; is CI usable (billing, runners)? A red X with no steps and 404 logs is
      "never started", not a test failure.
- [ ] Known-red tests recorded as todo before landing.
- [ ] Remote head re-fetched and equal to the planned base right before pushing.
- [ ] Secret scan of the outgoing range (and of any backup/snapshot push), remote visibility checked.
- [ ] `cherry-pick -x` for every salvage commit; absorption re-proven afterwards.

Deleting
- [ ] Each list shown in full; count and total in the owner's yes; open questions answered.
- [ ] Ignored files in each worktree scanned/archived (`git worktree remove` deletes them silently).
- [ ] No row is the primary checkout, `.git`, home, a harness-owned worktree, a custody copy.
- [ ] No archive, copy, receipt or evidence file inside any row of the same list.
- [ ] Each worktree and branch row's absorption proof and snapshot record the same fingerprint as the
      list (check 3); a worktree that changed since its proof is proved and preserved again.
- [ ] SUPERSEDED, EMPTY and ARCHIVED rows: check 3 meaning per verdict; SUPERSEDED and ARCHIVED dir
      and file rows have a VERIFIED archive proof re-hashed against the folder as it is now (checks 32-34).
- [ ] REGENERABLE dir rows: `keep_bytes=0` and no evidence or source files by extension (check 15).
- [ ] Each worktree row: an archive ref holds the worktree's current HEAD, detached HEADs included
      (check 20), before `git worktree remove`.
- [ ] Every oid pin (`update-ref -d` sha, lease value) is a full 40- or 64-hex id, non-zero, non-empty,
      tested immediately before the command (check 30).
- [ ] Each row's `delete_form` (`plain` or `extended`) declared before the yes; no `\\?\` retry after
      a failure; after a partial delete the row goes back to the owner (11.3).
- [ ] Evidence folder outside the repo or ignored by git; `.env*`, keys and tokens in keep-set
      archives listed to the owner and the archive location restricted (section 7).
- [ ] No full-zip ARCHIVED row whose receipt has `links_not_stored`.
- [ ] Delete runs from a cwd outside every target, sequentially, logging per-row exit codes.
- [ ] Afterwards: every row gone, `worktree prune --dry-run -v` read, free space measured, refs repointed.

Pushing archive refs or backup branches (only on the owner's words): check the remote's visibility
(never a public repo without the owner's words), exclude ignored files, secret-scan the range, push
create-only (no force). A backup push once sent full working state to public repos.

## 14. Read-only git techniques

| need | command | why it is read-only |
|---|---|---|
| no lock files, no index refresh | `GIT_OPTIONAL_LOCKS=0 git status` | status normally rewrites the index stat cache |
| would merging add anything? | `git merge-tree --write-tree --name-only TARGET BRANCH` (git 2.38+) | no ref, index or worktree change; it writes loose objects (harmless; `gc` drops them). Compare the result tree to `TARGET^{tree}` |
| patch already applied under another sha? | `git cherry TARGET BRANCH` (`-` = equivalent) / `git patch-id --stable` | read-only |
| a branch's own change | `git diff --shortstat $(git merge-base TARGET B) B` | not `TARGET..B`, which counts everything TARGET gained since |
| snapshot a dirty worktree | `( export GIT_INDEX_FILE=/abs/tmp.idx; git read-tree HEAD && git add -A && git commit-tree $(git write-tree) -p HEAD -m ... )` (section 6) | the variable covers every command, so the real index, HEAD and files stay untouched; ignored files excluded |
| park a commit safely | `git update-ref "refs/archive/$DATE/$KIND/$NAME" "$SHA" "$ZERO"` | create-only: fails if the ref exists |
| list archive refs | `git for-each-ref --format='%(objectname) %(refname)' refs/archive/` (prefix, trailing slash) | read-only. Not `'refs/archive/*'`: for `for-each-ref` a `*` does not cross `/`, so that pattern lists nothing for the nested `refs/archive/DATE/KIND/NAME` refs (observed). The prefix does not match `refs/archive-other/` (check 20) |
| portable backup | `git bundle create F --glob='refs/archive/DATE/*'` then `git bundle verify F` | read-only on the repo. `--glob` is a different matcher: its `*` **does** cross `/` (observed: it picked up all three nested refs), so `--glob='refs/archive/*'` would bundle every date. Check the heads with `git bundle list-heads F` |
| delete a local branch exactly | `git update-ref -d "refs/heads/$B" "$SHA"` after `$SHA` passed the check 30 oid test | fails if B moved since review (unlike `branch -D`); an empty or all-zero `$SHA` must never reach it |
| delete a remote branch exactly | `git push "--force-with-lease=refs/heads/$B:$SHA" "$REMOTE" ":refs/heads/$B"` after `$SHA` passed the check 30 oid test | fails if the remote moved since review; an empty expected value after the colon means "must not exist", and no colon means "use my tracking ref", so neither is a pin |
| remote head without fetching | `git ls-remote "$REMOTE" "refs/heads/$B"` | no local ref changes |
| what prune would do | `git worktree prune --dry-run -v` | never run plain `prune` as housekeeping |
| is this folder its own repo top? | `git -C P rev-parse --show-toplevel` must equal P **after normalising both** (backslash to slash, no trailing slash, case folded on Windows; check 16) | otherwise git walked up to a parent repo. git prints `/path/to/repos/x`; the row says `/path/to/repos/X` |
| busy worktree? | `git -C P rev-parse --git-path rebase-merge` (and the other section 8 markers) | presence = mid-operation |

## 15. Windows notes

- **Long paths**: a path of 260 characters or more (drive, folders and name) fails in many Windows
  APIs. The `\\?\` prefix (`\\?\UNC\server\share\...` for a share) switches that limit off, and also
  switches off path normalisation, which is why the literal-path test (section 1) forbids `.` and `..`.
  The prefix form is never a fix applied after a failure: it is declared **before** the yes, per row,
  in the list's `delete_form` column (`plain` or `extended`, section 10.1). When you fingerprint a
  path row, take its longest member path (row path plus the longest relpath in the manifest); if it is
  250 characters or more, declare `extended`. `extended` is the same literal path with `\\?\` in front
  (the real-path test of section 1 compares with the prefix removed); the dry run records the exact
  command with the prefix, and the owner sees it in the show. A delete that still fails with a
  path-too-long error is a SKIP (`FAILED-LONG-PATH`): no retry, no other form, no other command
  (section 11.3); the row goes into a new list declared `extended`.
- **Junctions and directory symlinks** carry FILE_ATTRIBUTE_REPARSE_POINT (0x400) and the directory
  flag (0x10). Remove one on the link itself, non-recursively, from PowerShell 7+:
  `[System.IO.Directory]::Delete($link, $false)` removes the link, never its target (not `cmd`
  `rmdir`, see section 1). Tests such as `isdir` follow links - use
  lstat / `Get-Item -Force` attributes.
- **subst drives and 8.3 short names** make a path look literal when it is not; the real-path test
  in section 1 catches them.
- **CRLF**: a worktree file that differs only in line endings is not a content change.
- **Files in use** make a recursive delete fail half way. Check first: `handle.exe -nobanner PATH`
  (Sysinternals) or close editors/servers; never kill processes the owner did not name.
- **Read-only attribute** blocks delete; clear it on that one file and retry once.
- **Hardlinked stores** (pnpm, cargo, some backups): `nlink > 1`; freed size is only the share whose
  links all sit inside the target.
- **Executable bit**: usually `core.filemode=false`; modes then come from the index, not disk.
- **Temp is not storage**: `%LOCALAPPDATA%\Temp` gets purged by other tools.

## 16. Limits of the absorption proof
- Lines are compared as counted multisets per file. A change that only **reorders** existing lines
  adds no new line, so it is not reported. Where order matters (config, migrations, ordered lists),
  diff those files against the target by hand.
- Binary files are compared whole: identical somewhere, or reported as differing.
- A line that lives in a different file of the target does not count; content moved to another path
  needs that path named as a `dir:` source, or a manual check.
- Submodules and nested repos are not inspected; they block the verdict.
- Open PRs are looked up in the remote's own repo and in the `parent` and `source` of a fork (checks
  23, 25, 26). A PR from some **other** fork of the same upstream, into a branch of a sibling fork,
  cannot be listed from here; a same-named head is seen only through the upstream's per-name query.
  A host other than `github.com`, or a remote whose fork status cannot be read, is
  `PR-STATE-UNKNOWN`: the owner checks those by hand and says so in an `# ANSWERED:` line.
- ABSORBED says the content exists elsewhere, not that nobody needs this copy (live use, handoff
  files, ignored files). It is evidence for the plan, never permission to delete.

## 17. Where the method comes from (comparison)

### Source 1 - our own campaign (primary)
A real multi-week cleanup of a repo with ~60 worktrees, dozens of branches and PRs, and ~300 GiB of
run/evidence folders. Phases 0-6 (preserve, zero-risk, archive-then-remove, salvage, landing, held,
debris), each with a review document, an owner "Yes, all N", and a receipt. What it taught:
three-way absorption proof, own-delta branch review, CRLF-normalised compare, temp-index snapshots,
create-only archive refs, hardlink-aware sizing, reparse scans, and that a fast-forward silently marks
open PRs MERGED.

### Source 2 - public skill packs (secondary; surveyed for the last 90 days, by stars)
Searched the highest-starred Claude/agent skill collections for cleanup and merge-planning skills
(Anthropic's skills repo, obra/superpowers, buildwithclaude, bonsai, awesome-copilot and others).
No public pack covers multi-branch merge planning, cherry-pick salvage or patch-id absorption; those
parts of this skill have no public equivalent.

Adopted:
- Per-item fingerprints re-checked immediately before deletion; plan expiry (approval max age).
- Scan ignored files before `git worktree remove` (it deletes them even without `--force`).
- Skip worktrees that are locked, mid-rebase/merge, in use, or on offline drives.
- Remote deletes with `--force-with-lease=refs/heads/B:<sha>`; local with `update-ref -d` + sha.
- Reflog to distinguish never-committed from merged; missing evidence = unknown = protected.
- Never touch harness-created worktrees or detached workspaces.
- Fixed order from outside the worktree: worktree, then branch, then `prune --dry-run`.
- A merged PR with the same head sha counts as evidence; unknown PR state is protected.
- Undo log (JSONL with shas) plus a `refs/archive/` namespace.
- A table of agent excuses paired with the rule that blocks each.
- A typed, specific approval phrase for destructive steps (here: the row count).

Rejected (they conflict with the deletion rules):
- `[gone]`-branch sweeps that run `worktree remove --force` and `branch -D`.
- Treating a stash as a backup; grep piped into `xargs` for deletion; deleting by branch age or date.
- `gh pr merge --admin`, `checkout --theirs/--ours` wholesale, `--no-verify`, `reset --hard` recovery.
- "apply recommended" bulk modes and machine-wide cache/trash wipes.
- Ancestry-only "merged" checks; `--force` on dirty worktrees.

### Source 3 - our session logs (lessons from incidents)
- A glob piped into a parallel delete removed 522 directories after only 3 names were shown, and a
  broad "you have sign-off" swallowed an open question -> full lists, count in the yes, open questions
  block approval, sequential deletes, no error suppression.
- `git status` in an unregistered folder reported the parent repo -> worktree rows must be registered
  and be their own top-level.
- An 84 GB evidence folder of per-run database copies -> bulk under `scratch\`, evidence outside.
- Planning/handoff files deleted as "ephemeral" under a repo rule; an uncommitted plan file lost ->
  handoff files are never junk; untracked/ignored files are catalogued.
- A volume removed before the owner's keep-list was collected -> collect keep-lists first.
- A tool purged Temp, taking live agent workspaces -> nothing of value lives in Temp.
- Deleting a base branch auto-closed a stacked PR that could not be reopened -> retarget first.
- A fast-forward auto-marked a never-merge draft PR as MERGED -> list ancestor PR heads first.
- A PR judged by diffing against an old base looked like -1,400 lines; its delta was +71/-3 -> own delta.
- A backup push sent full working state, including ignored files, to public repos -> visibility check,
  ignored files excluded, secret scan.
- 18 of 2,658 approved deletes failed on MAX_PATH -> the delete form (`plain` or `\\?\` `extended`) is
  now declared per row in the reviewed list, and a failure is a SKIP with no retry (section 11.3).
- An old "KEEP ALL" ruling, and a later regenerated cache, were not new approvals -> rulings stand
  until a fresh yes names the list.
- Owner preference: large coherent reviewed batches over many tiny ones; gates never skipped.
- A deletion-blocking hook also trips on read-only shell loops and regexes that mention delete
  commands -> do read-only searches with Python or rg, not shell loops; never reword a blocked delete.
