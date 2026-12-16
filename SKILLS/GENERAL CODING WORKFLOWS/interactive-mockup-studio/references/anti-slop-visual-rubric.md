# Anti-Slop Visual & Interaction Rubric (Mockup Quality Gate)

Use this checklist to reject throwaway AI UI mockups before showing them to an operator. Any **Auto-Reject** hit requires rework before presentation.

## Auto-Reject Signals (Slop Detectors)

1. **Dead Controls:** Any button, tab, search box, toggle, checkbox, or link that does nothing when clicked (or only fires `alert("Not implemented")`).
2. **Skin-Only Variants:** Two variants that share the same DOM skeleton and differ only in accent hue, border radius, or card shadow.
3. **Placeholder Prose:** `Lorem ipsum`, `Sample Title 1`, `Foo/Bar`, fake `$1,234,567` KPI cards disconnected from any interactive state, or empty charts.
4. **Generic AI SaaS Cliché:** Unrequested purple/indigo gradient hero banners, oversized rounded marketing cards on a dense operator tool, floating glassmorphism blobs, or gratuitous emoji clutter in production-grade technical chrome.
5. **Broken Offline / Iframe Behavior:** External CDN scripts/fonts, broken relative paths, fixed `100vh` traps that clip controls at `1280×720` or inside a `640px`-wide side-by-side comparison pane.
6. **Single-State Illusion:** Only renders a clean happy path; no visible blocker, validation error, stale state, empty state, retry/recovery, or cancellation flow.
7. **Theme Afterthought:** Dark mode works while Light mode has invisible white-on-white text, harsh pure-black borders, or hardcoded hex colors bypassing CSS tokens.

## Near-Finished Quality Bar (Pass Criteria)

| Dimension | Near-Finished Standard |
|---|---|
| **Visual Hierarchy** | Clear 3-level typography scale, crisp 1px structural hairlines, tabular numerals (`font-variant-numeric: tabular-nums`) on all counters/tables, consistent spacing rhythm (4/8/12/16px). |
| **Information Density** | Fits key status, primary workflow, and live preview comfortably inside `1280×720` without cramped overlaps or wasted vertical voids. |
| **State Cohesion** | Changing an option in a drawer, filter pill, or mapping row immediately updates summary badges, diff previews, validation blockers, and the final completion receipt. |
| **Edge-Case Honesty** | Explicitly surfaces what happens on unmatched rows, missing permissions, quota/disk pressure, or stale evidence — and lets the user test repairing or overriding it in the mockup. |
| **Keyboard & A11y** | Visible `:focus-visible` outlines, semantic `<button>`/`<label>`/`<input>` elements, `Escape` closes drawers/modals, ARIA states (`aria-expanded`, `aria-selected`) stay synced. |
| **Differentiation** | A reviewer can state in one concrete sentence why an operator would pick Variant A over Variant B (e.g., "faster 1-click default" vs. "better multi-pane live diff visibility"). |
