# GATE

Goal: deterministic proof, before any reviewer's judgment, that the change adds no new failure.

1. Run `gate.mjs`. It checks, against the baseline:
   - locked tests unchanged;
   - lint on every changed file (files outside the baseline are compared with their own version at the base commit); `skipped` when the config has no `lint_files` (repo without ESLint);
   - the whole-project typecheck;
   - tests related to the changed source files, plus every locked and changed test file; new failures re-run once. An existing test that passes on re-run is listed as flaky; a new test that does is a failure. With Jest or Vitest, a test file that reports no test at all is a failure too (the runner did not pick it up).
   No build, here or anywhere: the harness never runs the project's build.
   It writes `paths.gate(N)` and exits 0 on pass.
2. Pass: `make-checklist.mjs`, then `state.mjs transition CODE_REVIEW --reason "gate pass r<N>"` and continue.
3. Fail: show the new failures (the script's summary). `state.mjs transition IMPLEMENT --reason "gate fail r<N>"`. On `CAP:` follow the cap question in ORCHESTRATOR.md; "Accept as-is" logs `state.mjs override gate-fail "<reason>"`, runs `make-checklist.mjs` and transitions CODE_REVIEW.
