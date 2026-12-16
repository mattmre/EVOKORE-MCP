---
name: skill-audit-cleaner
version: 1.0.0
category: Evokore Extensions
description: Audits and cleans agent skill libraries (SKILL.md) and instruction files (AGENTS.md/CLAUDE.md) for Open Agent Skills spec conformance, bloat, dead links, PII/secret leakage, stale prose rules that belong in deterministic checks, and missing eval cases.
tags:
  - skills
  - audit
  - hygiene
  - evals
  - devops
---

# Skill Audit & Cleaner

A systematic workflow for keeping an agent skill library sharp, portable, honest, and deterministic — preventing prompt-dump bloat, stale claims, and brittle prose rules.

## When to Use

- Before cutting a public or team release of a skill repository.
- When skill search/discovery quality degrades due to overlapping, unused, or outdated skills.
- When `AGENTS.md`, `CLAUDE.md`, or `SKILL.md` files accumulate long prose rules that agents repeatedly violate (signaling a rule should be compiled into a linter, test, or hook instead).
- After importing or adapting third-party skills.

## Five-Stage Audit Protocol

### Stage 1 — Structural, Spec & Hygiene Check
Verify every skill conforms to the portable **Agent Skills Open Spec** (`SKILL.md` folder layout) plus repository hygiene standards:
1. **Portable Open Spec requirements:** Exactly one canonical `SKILL.md` entrypoint per skill directory (supporting docs belong in `references/`, `templates/`, or `scripts/`), with valid YAML frontmatter containing non-empty `name` (kebab-case, no template placeholders like `<kebab-case-name>`) and a trigger-focused `description`.
2. **Optional repository metadata:** Include `version` and `category` frontmatter where your repository tracks release metadata.
3. **Repository hygiene:** Pure LF (`\n`) line endings and zero build debris (`__pycache__/`, `.pyc`, `node_modules/`, `.DS_Store`, temp logs).
4. **Zero broken relative links:** Parse every Markdown link in every skill and verify the target exists inside the shipped tree.

### Stage 2 — Prose-to-Deterministic-Rule Audit (Ratchet Pass)
Inspect `AGENTS.md` and `SKILL.md` files for prose guardrails that should be enforced mechanically instead of begged for in prose:
- Flag rules like *"never commit secrets"*, *"always use LF"*, *"don't leave dead links"*, *"keep manifest hashes synced"*, or *"don't import across bounded contexts"*.
- For each candidate, classify as:
  - **Enforce deterministically:** Move to a linter, pre-commit check, CI script, schema validator, or unit test, then replace the paragraph with a 1-line command reference.
  - **Keep as judgment guidance:** Retain in prose only when human/model judgment is genuinely required (architecture trade-offs, design taste, triage).

### Stage 3 — Signal, Overlap & Honesty Triage
Classify every skill in the inventory into one of four verdicts:
- **KEEP:** High-craft, active, self-contained, and aligned with real project workflows.
- **UPGRADE:** Strong core purpose, but behind upstream fixes or referencing deprecated tools/SDKs.
- **MERGE / DEDUPLICATE:** Overlaps with a stronger canonical skill (pick one canonical winner and remove thin wrappers).
- **DROP (Quarantine first):** Unwired stubs, fictional APIs/scripts that do not exist in the repo, generic tutorial dumps that dilute semantic search, or private personal-machine workflows.

Verify every claim inside kept skills:
- Every referenced script, CLI flag, MCP tool, or make target actually exists.
- Unverified performance claims (e.g., *"93% reduction"*, *"40x faster"*) are backed by reproducible benchmarks or removed.

### Stage 4 — Privacy, Licensing & Supply-Chain Sweep
Scan all kept files for zero-tolerance leaks:
- Personal filesystem paths (`<drive>:\<user-home>\...`, `/Users/...`, `/home/...`, local drive mounts).
- Internal hostnames, LAN/overlay IPs, private repository names/SHAs, internal ticket prefixes, or personal handles.
- Real credentials, tokens, private keys, or non-placeholder email addresses.
- Missing upstream attribution: confirm MIT/Apache-2.0 licenses, pinned upstream commit SHAs, and `NOTICE` / `THIRD_PARTY_LICENSES.md` entries match the exact shipped inventory.

### Stage 5 — Skill Evaluation Cases (Eval-Driven Verification)
For every newly added or substantially edited skill, define at least:
1. **3 positive trigger prompts** where the skill *should* be selected by search/discovery.
2. **2 negative / near-miss prompts** where the skill should *not* misfire over a sibling skill.
3. **1 concrete behavioral check** verifying that following the skill produces the expected artifact structure, command execution, or refusal behavior.

## Output Format

Deliver a concise audit ledger containing:
1. Summary counts (`Total`, `KEEP`, `UPGRADE`, `MERGE`, `DROP`).
2. Per-skill verdict table with concrete `file:line` evidence (never vague opinions).
3. Prose-to-rule automation candidates.
4. Privacy/license/link scan receipt (exact zero-hit confirmation or blocking list).
5. Quarantine path (never permanently delete removed skills without explicit owner approval).
