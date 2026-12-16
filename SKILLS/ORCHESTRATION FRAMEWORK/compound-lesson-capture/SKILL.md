---
name: compound-lesson-capture
version: 1.0.0
category: Orchestration Framework
description: Batched end-of-session and post-wave distillation loop that converts verified bugs, review rejections, and architectural decisions into human-gated upgrades to tests, linters, skills, and project rules.
tags:
  - compound-engineering
  - devops
  - retrospective
  - skill-distill
  - continuous-improvement
---

# Compound Lesson Capture

Turns hard-won engineering lessons from completed sessions, code-review rejections, and production incidents into durable, reviewable improvements — so the software factory gets measurably smarter every week without silently mutating its own guardrails.

## Core Principle

Every surprise failure or cross-model review rejection is paid for once in tokens and engineering time. If the lesson stays trapped in a closed chat transcript, you will pay for it again next week. **Compound Lesson Capture** promotes verified lessons up the **Durability Ladder** — preferring deterministic tests and scripts over prose rules — in clean, human-approved batches.

## When to Use

- At the end of a feature wave, release campaign, or incident postmortem (`session-wrap` / `postmortem-writing` follow-up).
- When a cross-model validator catches a recurring defect class across multiple PRs.
- During a periodic DevOps maintenance sweep across recent merged PRs and review threads.

## The Durability Ladder (Choose the Strongest Applicable Target)

Always promote a lesson to the **highest** rung that can enforce it cleanly:

| Rung | Artifact | Best For |
|---|---|---|
| **1 (Strongest)** | Automated test / linter / schema check / CI gate | Invariants that can be checked mechanically (line endings, banned patterns, schema drift, API contracts, regression cases) |
| **2** | Tool / script / template improvement | Repetitive error-prone setup, packaging, or verification procedures |
| **3** | Existing `SKILL.md` or `AGENTS.md` refinement | Workflow sequencing, triage heuristics, or edge-case checklists that require judgment |
| **4 (Weakest)** | New `SKILL.md` | Only when a genuinely distinct, reusable workflow repeats >=2 times and does not fit an existing skill |

## Step-by-Step Workflow

### 1. Collect Verified Evidence Only
Gather lessons exclusively from **verified** artifacts in the completed wave:
- Confirmed bug root causes and their regression fixes (with commit SHA).
- Blocking findings raised by independent reviewers or cross-model validators.
- Environment/toolchain traps that wasted significant debugging time.
- Exclude unverified hunches, one-off typos, and speculative ideas.

### 2. Deduplicate Against Existing Guardrails
Before proposing any addition:
- Check existing tests, CI scripts, `AGENTS.md`, and `SKILLS/` to see if the rule already exists.
- If a prose rule already exists and was still violated, **do not add more prose** — escalate it up the Durability Ladder to Rung 1 (a deterministic test or check).

### 3. Draft Minimal, Surgical Candidate Upgrades
For each surviving lesson (cap batches at 3–7 high-signal items so human review stays sharp):
- Write the exact candidate diff (regression test, script check, or concise skill/rule update).
- Record the **Originating Evidence** (PR/commit/issue/postmortem reference) and the **Failure Mode Prevented**.
- Keep wording portable and project-appropriate (zero personal paths, secrets, or transient session diaries).

### 4. Validate Candidates Before Proposal
- Run affected unit tests or linters on candidate code/script changes.
- Verify no new skill duplicates an existing skill or breaks relative links.

### 5. Human-Gated Batch Approval
Present a concise **Lesson Promotion Batch** table for operator sign-off before merging:

| # | Lesson & Origin | Target Rung & File | Failure Mode Prevented | Status |
|---|---|---|---|---|
| 1 | `<concise summary + SHA>` | `Rung 1: tests/...` | `<what breaks if regressed>` | Ready for review |

## Hard Guardrails

- **No silent self-modification:** Never auto-commit or auto-merge policy, rule, or skill changes without explicit human approval.
- **No doc sprawl:** Update the single canonical skill, test, or ADR instead of spawning parallel `LESSONS-2026-XX.md` diaries.
- **Prune when adding:** When updating a skill with new guidance, delete obsolete instructions so total prompt footprint stays lean.
