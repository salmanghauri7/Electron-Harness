# IMPLEMENT

Goal: the locked tests pass, following the design with minimal, reused code. Round `N` = `state.rounds.implement`.

## Brief for `eh:eh-implementer`

- Design path; `paths.locks` (locked files) and `paths.red`.
- Touched modules' `ARCHITECTURE.md`, `docs/CODING_RULES.md`, `PLUGIN/vendor/ponytail/ruleset.md`.
- Commands: `unit_files`, and `node PLUGIN/scripts/check-changed.mjs` for the typecheck (the gate's own rule: errors on the lines the run changed; far faster than a whole-project `typecheck`). No lint: the gate lints once coding is done. Attempt limit: `limits.attempts_per_round`.
- Round `N` and notes path `paths.implNotes(N)`.
- Round 2+: the latest code review (`paths.codeReview(N-1)`) and gate report (`paths.gate(N-1)`), whichever exist.

Spawn it and wait.

## On return

- `RESULT: done`: `state.mjs transition GATE --reason "implementer done r<N>"` and continue.
- `RESULT: test-dispute`: show the test and the agent's reason. Ask: The test is wrong / The code is wrong.
  - Test is wrong: `state.mjs transition TESTS_FIRST --reason "test dispute: <test>"`.
  - Code is wrong: spawn the implementer again in this round with the user's note added to the brief.
- `RESULT: design-gap`: show the section and the reason. `state.mjs transition DRAFT --reason "design gap: <section>"` (amend mode).
- `RESULT: stuck`: show what kept failing. Ask: One more attempt (log `state.mjs override extra-attempt "<reason>"`, spawn again in this round) / I'll fix it myself (cap question in ORCHESTRATOR.md) / Stop the run.
