---
name: interactive-mockup-studio
version: 1.0.0
category: General Coding Workflows
description: Builds near-finished, offline-capable interactive HTML working-copy UI mockups and multi-variant UX labs with real client-side state, Dark/Light token parity, Simple-to-Command progressive disclosure, structured comparison galleries, and automated anti-slop verification.
tags:
  - ui
  - mockups
  - ux-lab
  - prototyping
  - anti-slop
  - frontend
---

# Interactive Mockup Studio (Working-Copy UX Lab)

Produces **near-finished, genuinely interactive working-copy prototypes** so operators can compare real layout and workflow architectures side-by-side before writing production application code — eliminating generic AI UI slop, dead wireframes, and superficial skin swaps.

## When to Use

- Designing or overhauling complex screens, multi-step wizards, operator dashboards, or component modules where seeing real working variations beats debating static text specs.
- Building a `/ux-lab` comparison gallery of 3–30 distinct interaction architectures for operator review, pin/compare, and decision selection.
- Auditing existing mockups to distinguish near-finished craft from sloppy throwaway prototypes.

Do **not** modify production application source code inside a mockup exploration unless the operator explicitly asks to promote a chosen variant into production.

---

## Six Non-Negotiable Craft Standards

### 1. Zero-Dependency Offline Resilience
- Every mockup must open cleanly **both** directly via `file://` and embedded inside side-by-side comparison `<iframe>` panes.
- **Zero external CDN links, zero Google Fonts imports, zero remote JS/CSS fetches.** Use system UI / monospace font stacks and inline `<svg>` icons/charts.
- Share common design tokens (`shared/lab-theme.css`) and simulation fixtures (`shared/lab-data.js`), while including graceful inline fallback defaults so a standalone file still renders crisply if opened alone.

### 2. Token-Disciplined Dark & Light Theme Parity
- Drive every surface, border, text hierarchy, accent, and status indicator through semantic CSS custom properties (`--bg-0..4`, `--bg-rail`, `--line`, `--line-strong`, `--tx-0..3`, `--ac`, `--ac-soft`, `--ok`, `--warn`, `--err`, `--info`).
- Support instant **Dark / Light** switching synced via `localStorage` and `window.postMessage` (so parent gallery theme toggles update every comparison iframe live).
- Reject generic AI aesthetic clichés (unmotivated neon purple gradients, giant hero padding on operator tools, low-contrast pastel badges, decorative cards with zero data density). See `references/anti-slop-visual-rubric.md`.

### 3. Progressive Disclosure: Calm Default + In-Place Command Expansion
- Include a clear mode switch (e.g., `Simple / Command Studio` or `Compact / Docked`) in the sticky mockup toolbar whenever the workflow serves both common and advanced tasks:
  - **Simple / Calm Default:** Minimal-interaction happy path completable on one screen with clear status pills and one primary action.
  - **Command / Advanced Mode:** Expands in place (slide-over drawers, resizable splitters, live inspector rails, diff/mapping tables) without forcing full-page navigation.

### 4. Real Client-Side Simulation Engine (Zero Dummy Controls)
- **Every visible control must work.** Buttons, filters, tabs, search inputs, scenario selectors, drawers, splitters, pause/resume/cancel/retry controls, and completion actions must mutate real client-side state.
- Include **both common happy-path scenarios and realistic difficult edge cases** (validation blockers, unmatched/corrupt inputs, partial failures, stale proofs, recovery/undo, resource-pressure guards).
- Use realistic, domain-authentic synthetic fixtures — **never** `Lorem ipsum`, `Item 1 / Item 2`, or placeholder `TODO` labels.
- Clearly label simulated runs as synthetic/preview receipts; never imply live backend or disk mutation occurred.

### 5. Substantive Architectural Differentiation (Never Skin Swaps)
When generating multiple variants, every variant must represent a **distinct interaction model** with explicit trade-offs — never the same layout with different colors or rounded corners. Examples of distinct families:
- Calm Default Card + Slide-Over Strategy Drawers
- Split Master-Detail Workbench + Live Diff Table
- Live Telemetry Flight Deck + Stage Runway + Structured Event Console
- Multi-Lane Queue + Safety/Guard Rail
- 2×2 Resizable Quadrant Studio (with draggable splitters & maximize toggle)
- Guided Stepper with Pinned Live Proof & Inline Repair

### 6. Structured Gallery Integration (`catalog.json` + Sticky Chrome)
- Publish `catalog.json` early in the lab root with one structured object per variant:
  `id`, `name`, `file`, `family`, `summary`, `strength`, `tradeoff`, `simple`, `advanced`, `scenario`, `edgeCase`.
- Give every variant a clean sticky top toolbar showing: variant ID badge, title, concise subtitle, mode toggle, Dark/Light toggle, and a `← Gallery` link (`index.html#<variant-id>`).
- Pair the variants with a unified gallery `index.html` supporting family filtering, side-by-side pin/compare iframes, and a trade-off decision matrix.

---

## Verification Gate (Required Before Presenting to the Operator)

Never present unchecked mockups. Before handing variants to the operator:

1. **External Asset Scan:** Assert `0` external `http://` / `https://` `href`, `src`, or `@import` URLs in all mockup HTML/CSS/JS files.
2. **Headless Functional Sweep:** Run a lightweight headless DOM or Playwright check (or JSDOM script) across **every variant × both modes × happy-path and edge-case scenarios**, asserting:
   - `0` uncaught runtime errors or console errors.
   - Every primary control, scenario switch, drawer/tab, and simulated completion flow transitions state cleanly.
   - Theme toggle switches Dark/Light tokens cleanly.
3. **Viewport & Overflow Check:** Verify compact desktop usability at `1280×720`, narrow comparison iframe widths (~`640px`), and wide screens — zero clipped primary controls, zero unintended horizontal scrollbars, visible keyboard focus rings.
4. **Anti-Slop Critique Pass:** Audit against `references/anti-slop-visual-rubric.md` (ideally via an independent reviewer model) and fix or cut any variant that feels shallow, repetitive, or slapped together.

## Output Format

Deliver:
1. Clickable links to `index.html` and every variant file + `catalog.json`.
2. Concise differentiation table (Variant ID, Family, Core Strength, Key Trade-Off, Tested Edge Case).
3. Verification receipt (external URL count, headless pass/fail matrix, viewport/overflow checks, known limits).
