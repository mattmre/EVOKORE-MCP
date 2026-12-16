# Cross-Model Software Factory — Round & Contract Templates

## 1. Self-Contained Delegation Contract (Tier 2 -> Tier 3/4)

```markdown
### Delegation Contract
- **Wave / Epoch:** `Wave-3 / 2026-12-15`
- **Task ID & Role:** `ENG-04 (Implementer)` or `VAL-ENG-04-R1 (Adversarial Validator)`
- **Model Family & Tier:** `Family B (High)` — distinct from author `Family A`
- **Workspace / Isolation:** Dedicated worktree on branch `<branch>` from base SHA `<sha>`
- **Owned Paths (write allowed):** `src/foo/**`, `tests/foo/**`
- **Forbidden Paths (read-only):** Everything outside Owned Paths, plus shared lockfiles/CI unless explicitly listed
- **Authoritative Inputs:** `<file-1>`, `<prior-findings-ref>`, `<exact-sha>`
- **Required Verification:** `<exact fast checks locally>` + `<exact suite offloaded to build host>`
- **Acceptance Criteria:**
  1. Concrete observable behavior or invariant
  2. Regression test reproducing the bug before fix and passing after fix
  3. Zero untracked debris, pure LF line endings
- **Required Output Format:**
  - Candidate SHA, files modified, exact commands run + pass/fail counts, open risks/unperformed checks
```

## 2. Atomic Finding Record Schema (Discovery Swarms — JSONL)

Each discovery shard emits one JSON object per line so Tier 4 validators and Tier 0 judges can deduplicate, validate, and compute empirical saturation curves:

```json
{
  "id": "R2-A4-022",
  "round": 2,
  "shard": "A4",
  "discoverer_model": "family-d-high",
  "file": "src/auth/scope.ts",
  "line": 142,
  "title": "Unparenthesized OR allows cross-tenant cascade delete",
  "current_severity": "S1",
  "potential_severity": "S0",
  "reproduction": "Steps or query proving the defect",
  "validation_status": "CONFIRMED",
  "validator_model": "family-b-high",
  "validation_notes": "Verified at commit <sha>; also affects batch endpoint"
}
```

Valid `validation_status` values: `CONFIRMED`, `DOWNGRADED`, `UPGRADED`, `DUPLICATE`, `REFUTED`.

## 3. Tier 0 Final Adjudication Output (`JUDGED-WORK-PACKAGES.json`)

```json
[
  {
    "wpId": "WP-06-01",
    "wave": 6,
    "priority": "P0",
    "title": "Enforce tenant isolation guard and parenthesized delete predicate",
    "ownerModule": "src/auth/",
    "ownedPaths": ["src/auth/scope.ts", "tests/auth/scope.test.ts"],
    "findingIds": ["R1-A4-003", "R2-A4-022"],
    "findingCount": 2,
    "maxCurrentSeverity": "S0",
    "maxPotentialSeverity": "S0",
    "acceptanceProof": "Unit + integration tests prove cross-tenant delete returns 403 and leaves sibling tenant rows intact",
    "validatorFamilyRequirement": "Different model family from implementer"
  }
]
```

## 4. Adversarial Cross-Model Sign-Off Receipt (Tier 4)

```markdown
### Independent Cross-Model Validation Receipt
- **Candidate:** `<repo>` @ `<exact-40-char-sha>`
- **Validator:** `<model-family-and-tier>` (independent of author `<author-family>`)
- **Round:** `VAL-R1` (or `VAL-R2`, fresh session)
- **Verdict:** `PASS` | `FAIL`
- **Blocking Findings:** (list with exact `file:line` and reproduction, or `None`)
- **Non-Blocking Findings:** (list or `None`)
- **Verified Checks:** (exact commands/scans observed at this SHA)
- **Unperformed / Open Checks:** (explicitly list anything skipped or blocked by environment)
- **Human Sign-Off Required:** Yes (merge / tag / publish remains operator-controlled)
```
