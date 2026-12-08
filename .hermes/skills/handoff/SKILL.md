---
name: handoff
description: >
  STATE-first session handoff command. Use when the user wants /handoff,
  handoff, handoff status, handoff doctor, close a session, update the current
  project's .ai/STATE.md, append to .ai/SESSION_LOG.md (unconditional), or initialize a
  project .ai/STATE.md. This skill delegates to ~/.local/bin/handoff. It never
  calls finish-wave, finish-day, fw, wiki handoffs, or network AI.
  Triggers on: "/handoff", "handoff", "закрой волну", "закрыть сессию",
  "handoff status", "handoff doctor", "handoff init", "handoff update",
  "handoff close".
---

# Handoff — STATE-first session command

## Description

`/handoff` is a local, STATE-first command that updates the current project's
operational state. It writes `project/.ai/STATE.md` (5-field cursor — only
`## Next Recommended Action` is rewritten) and appends a canonical entry to
`project/.ai/SESSION_LOG.md` on every `update`/`close`, unconditionally.

This skill delegates every action to the stable local entrypoint
`~/.local/bin/handoff`. It does not duplicate command logic, does not call
`finish-wave`, does not write to wiki handoffs, and does not use network AI.

## Stable entrypoint

```text
~/.local/bin/handoff
```

All invocations below use that path. If `~/.local/bin` is not in `PATH`, use
the full path explicitly.

## Subcommands

```text
~/.local/bin/handoff doctor
~/.local/bin/handoff status
~/.local/bin/handoff init --project <name> --yes [--root <path>]
~/.local/bin/handoff update --summary <text> --next <text> [--gate <text>] [--log]
~/.local/bin/handoff close --summary <text> --next <text> --gate <text> [--log] [--knowledge none|<path>]
```

`--log` is a deprecated no-op — the SESSION_LOG.md append is unconditional.

- `doctor`: read-only health check of the nearest `.ai/STATE.md`.
- `status`: read-only display of the nearest `.ai/STATE.md`.
- `init`: create `.ai/STATE.md` from `~/.ai/templates/STATE.md`.
- `update`: rewrite `## Next Recommended Action` in place and append the
  canonical `## <ts> — handoff update` entry to SESSION_LOG.md.
- `close`: same as `update`, but `--gate` is required; `--knowledge` records
  the knowledge-promotion decision in the log entry. The wrapper then prints
  a `[handoff] bd memories: N stored` count line (close only).

## Pre-close FLS scan

Before completing a handoff, silently scan evidence from the current session
for concrete workflow failures or repeated papercuts. A candidate may include a
user-forced correction, stop, or manual unblock; a violated scope, role,
permission, delegation, or stop gate; risk to unknown or untracked work;
ignored manifest drift; or repeated launcher, delegation, permission, or
tooling friction.

- Concrete current-session evidence is required.
- Report at most 3 `Learning Candidates`.
- Each visible candidate carries the canonical five `FLS_CANDIDATE` fields:
  `severity`, `recurrence_key`, `source`, `summary`, `evidence`. What used
  to be `owner` is expressed as a `component:<area>` tag on the intake
  write; violated invariants also carry an `fls:<recurrence_key>` tag.
- Do not duplicate an incident already recorded, accepted, dismissed, or
  otherwise explicitly resolved in the session.
- Exclude routine test failures, normal repair iterations, provider outages,
  speculation, and stylistic dissatisfaction.
- The scan performs one bounded intake write: qualifying items are filed via
  `papercuts add` (dedupe against the store first, fail-open on error, echo
  each `pc_id` in the report). It must not mutate files, runtime state, Git
  state, failure logs, or Beads, and it must not introduce a recorder or
  metadata schema.
- The scan must remain bounded and must never block handoff completion.
- When no candidate qualifies, show no visible Learning Candidates block.

## How to respond to user triggers

- User says "handoff", "/handoff", "закрой волну", "закрыть сессию":
  - If `summary`, `next`, and `gate` are explicitly known, run:
    `~/.local/bin/handoff close --summary "..." --next "..." --gate "..." [--knowledge none|<path>]`.
  - If any required field is missing, ask the user for it, or propose a
    summary/next/gate based on the current conversation and ask for approval
    before writing.
- User asks for status:
  - Run `~/.local/bin/handoff status`.
- User asks for doctor / check / audit:
  - Run `~/.local/bin/handoff doctor`.
- User asks to initialize a project:
  - Run `~/.local/bin/handoff init --project <name> --yes`.

## Hard rules

- Never call `finish-wave`, `finish-day`, or `fw`.
- Never write to `~/wiki/operational/handoffs`.
- Never use network AI for `/handoff`.
- Never fabricate current task, branch, test status, or gate result.
- `update` and `close` must use only the explicit arguments supplied by the user.

## Examples

```text
User: /handoff status
→ run ~/.local/bin/handoff status

User: закрой волну
→ ask: "Provide --summary, --next, and --gate, or approve this proposal: ..."
→ then run ~/.local/bin/handoff close --summary "..." --next "..." --gate "..."

User: handoff update summary fixed parser next add tests gate not run
→ run ~/.local/bin/handoff update --summary "fixed parser" --next "add tests" --gate "not run"
```
