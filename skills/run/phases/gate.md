# GATE

Goal: deterministic proof, before any reviewer's judgment, that the change adds no new failure.

1. Run `gate.mjs`. There is no baseline: the rule is "an error on a line this run changed is the run's to fix, even when it was there before". Changed lines come from `git diff -U0 <base_commit>`; a new file is all changed lines. Errors on other lines, and in files the run did not touch, are not checked (the pull request's CI compares whole projects). It checks:
   - locked tests unchanged;
   - lint on every changed file, keeping the errors on changed lines; `skipped` when the config has no `lint_files` (repo without ESLint);
   - the typecheck of the changed files, keeping the errors on changed lines. When `commands.typecheck` is a plain `tsc` run, only the changed files are checked, through the repo's TypeScript (`tsc-changed.mjs`: the program loads, only those files are type-checked; a changed tsconfig's own errors and declaration errors count too). Otherwise (a package script, another checker such as `vue-tsc`, project references) the command runs on the whole project whenever any file changed, and its errors are filtered the same way. A tsconfig problem TypeScript can't place on a line, an error whose path matches several changed files, or a checker that crashes fails the check as "could not run";
   - tests related to the changed source files, plus every locked and changed test file; failures re-run once. Any test that fails twice fails the gate. An existing test that passes on re-run is listed as flaky; a new test that does is a failure. With Jest or Vitest, a test file that reports no test at all is a failure too (the runner did not pick it up).
   No build, here or anywhere: the harness never runs the project's build.
   It writes `paths.gate(N)` and exits 0 on pass.
2. Pass: `make-checklist.mjs`, then `state.mjs transition CODE_REVIEW --reason "gate pass r<N>"` and continue.
3. Fail: show the new failures (the script's summary). `state.mjs transition IMPLEMENT --reason "gate fail r<N>"`. On `CAP:` follow the cap question in ORCHESTRATOR.md; "Accept as-is" logs `state.mjs override gate-fail "<reason>"`, runs `make-checklist.mjs` and transitions CODE_REVIEW.
