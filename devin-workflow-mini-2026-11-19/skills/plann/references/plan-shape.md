# Plan shape — semantic contract, not an every-heading form

Merge or expand sections in proportion to the change. A local fix may fit one page; a cross-cutting change needs substantive contracts. Do not optimize for length. Use the authority/evidence distinctions in the parent `SKILL.md`; this template is not a separate competing policy.

```markdown
# <Change> — implementation plan

**Status:** BLOCKED | PROVISIONAL | REVIEWABLE (≠ plann2 READY)
**Prepared:** YYYY-MM-DD
**Baseline:** <repo / branch / HEAD / relevant dirty or untracked facts; unavailable fields explicit>
**Sources:** <durable quotes/locators and verified portable files; not old-chat-only links>
**Unverified / blocked:** <specific gaps, or none>

## Goal and scope
- Accepted outcomes and observable before → after behavior.
- Accepted constraints, explicit rejections, true non-goals, and preserved behavior.
- Reported symptoms are REPORTED; a causal diagnosis needs OBSERVED evidence.

## Existing system and evidence
- Relevant inspected subsystems, actual file:symbol locators / scoped commands, baseline.
- Other affected consumers; materially uninspected seams and why.
- DECIDED quotes or durable references for important user decisions; OBSERVED only from this run.

## Behavioral and integration contracts
- Before/after examples, error and state transitions, invariants and compatibility.
- Any user-visible behavior contingent on approval is explicitly CONDITIONAL, not silently asserted.

## Proposed technical design
- Coherent approach, proposed interfaces, integration details, failure considerations.
- Why a credible smaller option would not suffice if proposing broader machinery.
- Conflicts with earlier DECIDED technical direction: DECIDED + conflicting OBSERVED locator + OPEN resolution.
- Decision-defining snippets only, identified by the decision they capture; no full routine code bodies.

## Draft implementation deliverables
For each genuine deliverable:
- Result: what is observable/usable after it.
- Edit seams: verified current paths/symbols vs proposed new ones.
- Design work: non-obvious changes and boundaries; no routine coding script.
- Dependencies: actual prerequisites and conditional approval gates.
- Verification: discriminating expected assertions and runnable scenario if known.

- For each significant behavior contract: owning deliverable, a plausible incorrect *semantic substitution*, and an assertion that measures the substituted behavior itself (not a surviving neighbor).
- Verified baseline: command/scope + ACTUAL result only if run during planning. Exact numbers recomputed, not recalled.
- Planned verification: future command/scenario + EXPECTED result (NOT RUN).
- Proposed check: test seam or command to confirm in execution (NOT RUN).
- State-changing events vs re-renders: hygiene/ordering/dedup checks apply to the creating event, never to a refresh/ack/mode-switch that must preserve state.
- Coverage: walk the source's own kill/refusal/constraint lists item by item — carried with locator or explicitly excluded with reason; umbrella paraphrases do not count.

## Decisions, dependencies and gates
- DECIDED with brief quotes / durable locators; PROPOSED with clear scope.
- `PROPOSED P1 — affects <observable behavior> — approval: user required — decision: <specific choice/question>`.
- Conditional dependent work/checks stay conditional until decision.
- OPEN items: consequence, resolver, safe work allowed, blocked work.

## Source packaging and next-session start
- Verified portable companion paths relative to this plan / repo baseline / immutable version-pinned URLs; snapshot or recheck load-bearing dirty/untracked evidence.
- For important excerpts: sections included, sections deliberately omitted and rationale; hash optional.
- First safe recon/review action; what must be revalidated if HEAD/dirt changed.
- Handoff is to independent red-team/authorization, not implicit execution.
```

## Depth calibration

- **Local bug:** short state/behavior contract, one suggested edit seam and a regression check; no forced waves or matrix.
- **Multi-module change:** affected consumer contracts, likely integration boundaries, only genuine dependent deliverables.
- **Systemic or high-risk work:** explicit invariants, data/compatibility transitions, dangerous failure scenarios, conditional approvals and portable evidence. Do not fill unused headings as ceremony.
- **Insufficient evidence or unresolved authority:** deliver the best partial design with BLOCKED/PROVISIONAL and named gaps. Do not pad it into a confident implementation guide.

## Save-time review (short, but explicit)

1. **Source → plan:** enumerate accepted goals, rejections and constraints from conversation/source — walk the source's own lists item by item; map each to a contract, deliverable or deliberate exclusion with reason.
2. **Plan → source:** inspect DECIDED quotes, OBSERVED locators and scope; downgrade unverified inherited assertions to REPORTED. Comparisons checked for semantic comparability (same parameter/state/source/moment/modality).
3. **Acceptance:** for each significant behavior, test the planned assertion against one concrete wrong semantic substitution — the assertion must fail under that substitution, not merely pass alongside it. Record untested lower-risk behavior groups if deliberately out of scope.
4. **Exclusions:** name important uninspected subsystems, omitted source sections, and deliberately excluded work. Avoid a per-file activity ledger.
5. **Portability:** verify load-bearing source references really resolve from the handoff package or baseline. A checked link does not substitute for necessary decisions written in this plan. Mirror rule + preservation mechanism both named where repo/deployed copies can drift.
6. **Authority:** visible/security/destructive/compatibility proposals needing user approval have conditional dependent work and checks. Undefined mandatory product semantics (modes/policies/thresholds the implementation branches on) is BLOCKED for the dependent scope, not PROVISIONAL.
7. **Proportion:** remove speculative layers, artificial waves, exact routine code, boilerplate and unnecessary companions.
8. **Labels:** every executor-facing label/shorthand/guard-ID is defined where used, not only cited.
