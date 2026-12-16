# Metrics and observation boundaries

These measurements describe the authored catalog snapshot. They are not a runtime benchmark, instruction-following score, provider billing record or claim of quota savings. No build, test suite, provider call or model evaluation was run during catalog authoring.

## Authored inventory

| Quantity | Value |
|---|---|
| Trait definitions | 100 |
| Work styles | 10 |
| Definitions per style | 10 |
| Referenced source files | 25 |
| Complete trait-file bytes, total | 128806 |
| Complete trait-file bytes, minimum / median / maximum | 1146 / 1279.5 / 1473 |
| YAML frontmatter UTF-8 bytes, total | 97793 |
| Provenance kind counts | skill-derived: 97; persona-derived: 3 |

Sizes come from UTF-8 files on disk, including the full Markdown body for complete-file bytes and excluding delimiters for frontmatter bytes. The median averages the two central sorted values. Index and manifest formatting are not counted as trait context.

## Manifest aggregate digest

`manifest.files_sha256` is SHA-256 over the UTF-8 encoding of concatenated rows in the existing `manifest.files` order. Each row is the exact path, one NUL byte (`0x00`), the lowercase hexadecimal file SHA-256, another NUL byte, the unpadded base-10 byte count, and one LF byte (`0x0A`):

```js
sha256(Buffer.from(
  manifest.files.map(f =>
    f.path + "\0" + f.sha256 + "\0" + f.bytes + "\n"
  ).join(""),
  "utf8"
))
```

Use the listed order when reproducing the aggregate; the authoring generator orders entries with `a.path.localeCompare(b.path, "en")`. Paths retain forward slashes and their `TRAITS/` prefix. The aggregate is not JSON serialization, so JSON key ordering, separators and ASCII escaping do not apply. Individual file hashes cover exact raw bytes without line-ending normalization.

The `files` list excludes `manifest.json` itself to avoid a self-hash cycle. The separate `sources` entries are not directly concatenated into this aggregate; their pinned source hashes are validated separately.

## Runtime selection observations

For a successful selection, records retain caller-supplied `origin_kind`, `origin_ref` and optional `reasons`; scope; selected and structurally excluded IDs; full trait hashes; catalog, trait-set and emitted-context hashes; exact emitted context text and UTF-8 byte count; work/source binding; and the selection owner. Binding, scope, owner and current catalog/source checks validate the request and retained identities, but do not authenticate actual persona or call-stack authorship. Inventory size does not equal emitted context size.

Runtime usage distinguishes `selected_core_context_bytes`, `emitted_context_bytes` and `context_wrapper_bytes`. The native tool emits one content-text JSON response without a `structuredContent` duplicate. `emitted_result_json_bytes` measures that JSON content text, excluding the MCP envelope; its scope is `tool-result-content-text-json-excludes-mcp-envelope`.

The native heuristic `utf16-code-units/4-not-provider-usage` estimates tokens as `ceil(context_text.length / 4)`, using JavaScript UTF-16 code units. UTF-16 code units differ from measured UTF-8 bytes. This estimate covers `context_text` only and is neither a tokenizer measurement nor a provider usage observation. Provider-reported tokens, billing and account quota evidence remain separate. Caller-supplied reported or observed token values do not become server-observed measurements; observed values remain explicitly unverified (`observed_tokens_verified: false`).

## Pilot limits and evaluation

Four traits, 4,096 context bytes, two inspection rounds and one delegate are chosen pilot limits, not measured optima. A successful selection records structural scope exclusions. A declared conflict, too many applicable traits or too many emitted context bytes rejects the entire selection transaction before any selection or usage record is persisted. The server neither truncates requirements nor records limit-based exclusions.

A successful selection with no applicable traits retains its scope exclusions and usage record, emits `context_text: ""` with zero context bytes and estimated tokens, and returns an inspection plan stopped with `no-selected-traits`. It has no advisory header and cannot accept an assessment.

Inspection stopping is a separate outcome: a valid recorded assessment retains its verdict, effective verdict and stop reason. Further assessment rounds are rejected once stopped or at the round limit; unresolved or inconclusive results do not become approval. A source, scope, policy or trait-byte change can invalidate a prior selection.

A later effectiveness comparison should hold task/source, native role, model routing, effort, host, permission context and required panel depth fixed; vary only explicit trait selection; record comparable outcomes and all failures. Selecting a trait is not evidence it was followed. Repeated, failed or inconclusive assessments do not become approval. No such comparison has run for this pilot.

The [catalog index](./catalog.json) and [manifest](./manifest.json) permit future size and coverage analysis. Recompute the authored snapshot after editing traits instead of carrying historical values forward.
