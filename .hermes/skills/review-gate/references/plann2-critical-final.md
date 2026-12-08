# Application record: review-gate hook in live plann2

Applied verbatim 2026-10-27 to the `## Execution and evidence` section of `~/.omp/agent/managed-skills/plann2/SKILL.md` after the completed free-DeepSeek pilot. The live plann2 copy is authoritative; the default entry below still names the free route and is UPDATED in the live copy when the reviewer default changes. This file preserves the originally applied text.

# Originally applied text (2026-10-27, free-DeepSeek default)

### review-gate hook (critical checkpoints + cumulative final)

- **Where it connects:** after worker STOP and Primary pre-verification, at the critical checkpoints designated in the roadmap, and once at cumulative final acceptance of a long multi-wave plan. Ordinary waves still use worker checks plus independent Primary acceptance and do not dispatch the reviewer mechanically. A short, non-critical plan does not acquire an automatic final review from this rule. This section declaratively connects an already-installed skill; it is not a runtime event hook and creates no new gate type.
- **Protocol and coverage:** first load `skill://review-gate`, then curate the exact-state brief. A checkpoint covers the accumulated delta since the last actually reviewed state, including intervening ordinary waves; cumulative final covers the whole original plan baseline. Include authorized dirty/untracked content in the snapshot identity without forced commits.
- **Evidence holds:** `NEED_EVIDENCE` and route/quota/runtime failures keep the review gate open; they are not a PASS or a code rejection. Primary obtains the named evidence or records the external blocker before acceptance. Do not silently switch provider/model or invent another repair allowance.
- **Default entry:**

  ```bash
  bun ~/.omp/agent/managed-skills/review-gate/scripts/review.ts --cwd <repo> --brief <authorized-brief-path>
  ```

  Default backend is OpenCode with the free DeepSeek model (`opencode/deepseek-v4.1-flash-free`), read-only, pinned, no paid or alternate-model fallback. The native backend stays inactive as an explicit opt-in: `--backend native --model <provider/id>` (or `.../scripts/review-native.ts`), requiring an exact model id.
- **Existing preflight is unchanged:** the READY assessment (or recorded user waiver) and the current-wave contract still gate dispatch, including the corrective wave. review-gate is entered only from a state that already passed that preflight.
- **Shared correction budget:** plann2's initial completed submission plus ONE corrective submission is the same allowance review-gate inherits. Findings from a checkpoint are batched by Primary into that single corrective wave; review-gate never opens a second counter or a parallel allowance. Exhausting the shared allowance stops the wave and requires explicit revised authorization, exactly as the existing budget rule states.
- **Who decides:** the reviewer produces evidence and `RG-###` findings; Primary batches them, dispatches the authorized corrective wave, re-verifies, and retains sole acceptance authority. A reviewer PASS is never acceptance, execution permission, or merge/publish approval.
- **Scope limits:** does not modify the preflight core, the wave contract, STOP semantics, one-writer discipline, or the plan's requirements. It adds no mandatory report file, no task database, and no automatic premium review, council, Claude escalation, commit, push or publication.
