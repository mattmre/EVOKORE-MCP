---
name: panel-design-an-interface
description: Use when an operator needs 3+ radically different interface designs for a deepening candidate, evaluated under "Design It Twice" (Ousterhout) constraint differentiation, with prior PRD/ADR consumed in place of ad-hoc requirements gathering.
aliases: [design-an-interface, interface-design-panel, design-it-twice]
category: orchestration
tags: [panel, interface-design, ousterhout, design-it-twice, architecture]
version: 1.0.0
requires: [panel-of-experts]
upstream: mattpocock/skills
upstream-sha: 90ea8eec03d4ae8f43427aaf6fe4722653561a42
upstream-path: design-an-interface/SKILL.md
license: MIT
resolutionHints:
  - design an interface
  - design it twice
  - parallel interface designs
  - compare interface shapes
  - explore module shapes
---

# Design-an-Interface Panel

Follow the [panel operating contract](../PANEL_OPERATING_INSTRUCTIONS.md) for the selected scope. Roster selections, questions, pairings and templates are illustrative lenses, not required phases or output quotas. Distinguish simulated perspectives from independent executions; report skipped work honestly and retain actual user/repository-required reviews. Assess feasibility here; separate investigation needs a named unresolved unknown or governing acceptance requirement.

## When to use this skill

Use when a deepening candidate (typically surfaced by `improve-codebase-architecture`) has several viable interface shapes and the operator needs structured design exploration before committing. Compare the selected alternatives and use `docs/interface-designs/<slug>-comparative.md` when persistence is authorized.

This panel is the `design-an-interface` archetype registered in panel-of-experts SKILL.md `## Injection Points`.

## Adapted From Upstream

This panel archetype is adapted from `mattpocock/skills @ 90ea8eec03d4ae8f43427aaf6fe4722653561a42 / design-an-interface/SKILL.md`, MIT licence (c) 2026 Matt Pocock. EVOKORE adaptations:

1. **Collapsed from sibling skill into panel archetype.** Upstream ships `design-an-interface` as a standalone skill. EVOKORE registers it as a panel-of-experts archetype using the selected lenses and evidence contract; registration does not execute a fixed cycle or add a feasibility gate.
2. **Requirements-gathering replaced with prior-PRD/ADR read.** Upstream asks the operator for requirements interactively. EVOKORE reads `docs/prd/<slug>.md` (produced by Phase 3 PRD work) and any matching ADR at `docs/adr/<slug>*.md` first, falling back to the operator only when neither artifact exists.
3. **Convergence artifact.** When writes are authorized, persist the selected designs at `docs/interface-designs/<slug>-comparative.md` with the recommendation and any material dissent. For read-only or frozen-source work, return findings and an external/parent receipt reference under the operating contract.
4. **Vocabulary alignment.** All panellists use [LANGUAGE.md](../../../ARCHITECTURE/improve-codebase-architecture/LANGUAGE.md) terminology (module, interface, seam, adapter, depth, leverage, locality) plus the chosen bounded context's domain vocabulary (per `your project bounded-contexts ADR (`docs/adr/`)`). No drift to "service," "component," or "boundary."

## Panel Composition

| Expert | Role | Primary Lens |
|---|---|---|
| **Dr. Hana Yamamoto** | Minimum-Surface Designer | Aim for 1-3 entry points max. Maximise leverage per entry point. Allergic to wide interfaces. |
| **Marcus Beresford** | Flexibility Designer | Orthogonal capabilities, support many use cases and extension paths. Allergic to baked-in assumptions. |
| **Sofia Andersson** | Common-Case Designer | Optimise for the most common caller; default case trivial; asymmetric escape hatch for edge cases. Allergic to "principle-of-least-power" violations on the hot path. |
| **Dr. Lin Wei** *(optional)* | Paradigm Designer | Design around a specific paradigm (event-driven, declarative, ports & adapters, CRDT). Activated only when dependency category warrants it. |
| **Priya Sharma** | Feasibility & Convergence (Devil's Advocate) | Stress-tests every design against the bounded context, locality, and rollout cost. |

Sofia Andersson and Priya Sharma are existing personas in `expert-roster.md`. Yamamoto, Beresford, and Lin Wei provide constraint-differentiation lenses for this archetype; invocation does not authorize roster changes.

## When to Invoke

- A deepening candidate from `improve-codebase-architecture` has several viable interface shapes worth comparing.
- Operator says "design it twice" or "compare interface options."
- A new bounded-context-spanning seam is being introduced (rare; prefer in-context seams first).
- A widely-imported module is being widened — the leverage-vs-surface trade-off needs an explicit panel decision.

Do **not** invoke for trivial single-method modules; one designer's opinion suffices.

## Review Protocol

### 1. CONVENE — Frame the problem space

Before solo work begins, the convening expert (typically Priya) writes a user-facing problem-space brief:

- Constraints any new interface must satisfy. Read `docs/prd/<slug>.md` and `docs/adr/<slug>*.md` first; lift constraints rather than re-eliciting.
- Dependencies and their categories per [DEEPENING.md](../../../ARCHITECTURE/improve-codebase-architecture/DEEPENING.md).
- The bounded context (per `your project bounded-contexts ADR (`docs/adr/`)`).
- A rough illustrative code sketch — not a proposal, just a way to ground the constraints.

### 2. SOLO — Each designer produces a radically different design

For each selected design, consider:

1. Interface (types, methods, params — plus invariants, ordering, error modes).
2. Usage example showing how callers use it.
3. What the implementation hides behind the seam.
4. Dependency strategy and adapters (per [DEEPENING.md](../../../ARCHITECTURE/improve-codebase-architecture/DEEPENING.md)).
5. Trade-offs — where leverage is high, where it's thin.

Use distinct constraints to explore substantively different designs. Consolidate equivalent shapes; revisit them only when new evidence or a material unresolved trade-off warrants it.

### 3. CHALLENGE — Cross-examine

Challenge material findings once; illustrative question: "Does Marcus's flexibility design add an extension hook that no caller in the bounded context needs?" Record actual challenges and skipped work; further rounds follow the operating contract.

### 4. CONVERGE — Compare and recommend

Compare designs in prose (no tables) by:

- **Depth** (leverage at the interface)
- **Locality** (where change concentrates)
- **Seam placement** (where the interface lives, what's behind it)

Give one opinionated recommendation. If elements from multiple designs combine well, propose an explicit hybrid with rationale. Capture the dissenting position separately.

### 5. FEASIBILITY — Assess the recommendation

Assess rollout cost, blast radius, test surface and ADR drift directly. Request the [Feasibility Panel](feasibility-research.md) only for a named unknown this review cannot resolve or an actual user/repository acceptance requirement. State the bounded reason; otherwise record separate feasibility as skipped.

### 6. DELIVER — Persist the comparative

When writes are authorized, use `docs/interface-designs/<slug>-comparative.md` for the relevant material below; otherwise return an external/parent receipt reference:

- Problem-space brief (from CONVENE).
- Selected designs and their actual reviewer identities or simulated lenses.
- Actual challenge log, or skipped status.
- Recommendation (with rationale) and dissenting position.
- Direct feasibility assessment; separate report reference only if performed, otherwise skipped with reason.

Return the artifact or receipt reference to the invoking task. If `orch-refactor` is selected for authorized follow-up work, it can read this comparative.

## Anti-Patterns

- **Don't let designers converge prematurely.** Radical difference is the point.
- **Retain the comparison evidence.** Use the authorized artifact or external/parent receipt to preserve the trade-offs.
- **Balance effort with design quality.** Assess implementation effort alongside depth, locality and the actual constraints.
- **Don't propose interfaces that span bounded contexts.** That's the bounded-context-violation anti-pattern; route to ADR amendment first.
- **Don't re-elicit requirements when a PRD/ADR exists.** Read them.
