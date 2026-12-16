---
name: arch-aep-runner
description: Use when running one local slice through align, execute, and prove. This is the operator factory cycle, not the orchestration framework's Architecture and Planning backlog.
model: opus
routing-task: architecture
---

# ARCH-AEP Runner

One slice. Three phases. Prove with runtime, not tests-as-evidence.

## When to use this skill

Use when the user says ARCH-AEP, Align-Execute-Prove, or “review then fix this rail/slice.”

## Executable cycle

### ALIGN
- Name the slice in one sentence and what “done” looks like (a command + expected output).
- Write or update a row in the program status / next-session if the slice is tracked.
- **Forbid:** 20×20 agents, unbounded review-fix, COMPLETE without a smoke command.

### EXECUTE
- Implement only that slice. Drive tests at the **shipped** function.
- Local gate after the slice:
  ```bash
  npm run build
  python3 scripts/smoke_pipeline.py
  npx vitest run <touched tests>
  ```

### PROVE
- `EVIDENCE:` command output from the production path.
- `SMOKE:` name the tier (floor+ceiling via `smoke_pipeline.py` is the default).
- If it is not proven, label `EXECUTE_DONE_WITH_OPEN_DEBT` — never COMPLETE.

## Stop rule

0 new Critical/High after one skeptic pass → stop. One remediations loop + one re-attack max.

## Composition

An unscoped `execute_skill` still returns up to four direct skill bodies. That is a menu, not a phase. Pass `phase_skill` set to one direct edge to load only that skill. The tool does not read a run file. A token is bound to the arguments that minted it, so an unused token from a different payload does not authorize this call. Once this skill is approved, the session skill flow covers this file and its direct edges. The next wake in that session, including a different `phase_skill`, does not need a new token while this file is unchanged. A skill outside the graph, a changed file, a quarantined skill, or a new process still asks.

Operator notebook, copied into the call. The tool does not read this file:

slice: one sentence
phase: orch-plan
stop: after the named smoke command
note: do not read a run file from inside the tool

Pass `slice_sentence` as the slice line and `phase_skill` as the phase line.

- During align, invoke orch-plan skill.
- After the slice is cut, invoke orch-tdd skill.
- After implementation, invoke pr-manager skill.
- After the gate, invoke verification-quality skill.
- When the slice stops, invoke session-wrap skill.
