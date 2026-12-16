---
name: panel-of-experts
description: Review a concrete artifact through relevant technical perspectives across 21 curated software-engineering panels and report evidence-backed defects, dissent and unresolved risks.
aliases: [expert-panel, panel-review, expert-review, panel, experts]
category: orchestration
version: 3.2.0
model: opus
routing-task: architecture
---

# Panel review

Run when the user requests a panel or the target repository requires one for a named risk. A reference to this skill in another template does not mandate another panel. Select one relevant domain; do not invoke all default domains.

Establish the artifact, source identity, acceptance criterion and decision. Use the supplied context and load the matching domain guidance only. See [PANEL_OPERATING_INSTRUCTIONS.md](PANEL_OPERATING_INSTRUCTIONS.md) for the review contract. The [curated 21-panel roster](expert-roster.md) and [persona authoring guide](PERSONA_AUTHORING_GUIDE.md) are lookup references, not mandatory prompt payloads.

Use distinct relevant lenses, including a skeptical examination of the proposed behavior. Identify simulated perspectives as one model's analysis. A real independent review uses a separate reviewer with the required independence (`cross-model-software-factory`); several personas do not create it.

Report actionable findings with location, evidence, consequence, proposed correction and the check that would confirm it. Combine duplicate findings. Preserve material disagreement and missing runtime evidence. If no actionable defect survives, report what was checked and its limits. Do not manufacture questions, strengths, objections or words to fill a quota.

One challenge round is the default. Additional rounds require a specific unresolved material disagreement, new evidence, or an explicit requested depth. Each additional round must identify what it can resolve; do not replay the same arguments.

Assess feasibility alongside the recommendation. A separate feasibility review is needed only when a material dependency, deployment constraint, cost or technical approach remains unknown. It is not a universal gate after every review.

Keep the full useful findings and source/evidence identity in one report or existing review record. Reference the report rather than repeatedly copying it. Record actual phases and limitations. A read-only assignment or frozen product tree uses the parent/external evidence location; absence of a report file does not mean no analysis ran.

Success means useful defects found or an evidence-backed bounded no-findings result. Word counts, expert biographies, disagreement volume, score totals and a completed template do not establish quality, runtime acceptance or permission to merge/release.

## Injection Points

Domain panel files under `panels/` (for example [design-an-interface.md](panels/design-an-interface.md), [architecture-planning.md](panels/architecture-planning.md), [code-refinement.md](panels/code-refinement.md), and [security-audit.md](panels/security-audit.md)) plug into the active review phase here to supply domain-specific lenses without expanding the base operating instructions.

## Native harness handoff

The generic JSON is an instruction template, not a generic model executor. Use `node scripts/panel-review-plan.js --plan <inputs.json>` to materialize active phases, then execute them with the native harness. Conditions that skip a stage produce null outputs; they do not imply PASS. `--assemble <receipt.json>` validates actual results and returns a report compatible with panel persistence. It never invokes a model or grants permission. Read-only reviewers return results to the integration owner.

The Node helper runs on Linux and Windows. Shell command examples use the target machine's paths. Do not infer that a template, a plan or a report means the reviewers ran; retain actual source-bound native receipts.
