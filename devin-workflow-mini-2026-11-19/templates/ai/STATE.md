# Project State

## Purpose
[Short description of the project]

## Mode & Gate
- **Mode:** [Active work mode]
- **Gate:** [Last gate status]

## Invariants
1. [Invariant 1]
2. [Invariant 2]

## Next Recommended Action
[What to do next]

## Truth Sources
- This repo uses `.ai/STATE.md` as current operational truth where present.
- `.ai/SESSION_LOG.md` is the append-only journal; `handoff update`/`close` write every entry there unconditionally.
- Wiki `_CURRENT_STATE.md` handoffs are legacy evidence only.
- `finish-wave` is an optional fail-closed legacy writer, never a workflow gate.
- `/handoff` is the repaired project-local STATE writer; it must not write wiki handoffs or invoke `finish-wave`.
- Beads and `projects.yaml` are deferred.
- `/agy` delegation is bounded and exclusive.
