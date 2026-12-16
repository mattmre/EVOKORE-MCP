# ADR 0001 — Append-only session manifests

**Status** Accepted on 2026-04-14

## Context

Independent writers can read the same session snapshot, change different fields and overwrite one another. Rewriting a whole JSON document also risks leaving a partial file after interruption.

## Decision

[SessionManifest](../../src/SessionManifest.ts) records events in a per-session JSONL file. Each append serializes one event and a newline. The reader folds records in order, with later values taking precedence. The [event schema](../../src/SessionManifest.schema.ts) defines the supported records.

## Consequences

Readers can skip malformed lines and recover the remaining history. A skipped or failed write may leave incomplete state. Concurrent processes still need to coordinate compaction. The compactor replaces a large log with a snapshot record and writes a compatibility JSON snapshot. The default threshold is 1 MB.

Keep session storage private. The manifest supports continuity and cannot establish an independent audit trail.
