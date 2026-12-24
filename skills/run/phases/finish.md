# FINISH

1. Set the decisions file front matter `status: complete`.
2. `check-review.mjs --bundle` (adds the code-review rounds to `<id>-reviews.md`). Suggested commit (you commit): `docs(<module>): reviews for <id>` with that file. Then `pr-summary.mjs` writes `paths.pr`. Show its path and its key lines: acceptance criteria with their tests, existing tests changed or deleted, manual checks before merge, overrides, known minors, flaky tests, rounds. If the Gate section says code changed after the gate result, say that first: that code was neither gated nor reviewed. Add the docs changes from DOCS_UPDATE (decisions from `decisions/<run-id>.md`, ARCHITECTURE sections) and say the user can ask for doc edits now: apply them (module docs are writable in this phase) and re-run `check-docs.mjs`. `DECISIONS.md` and other runs' `decisions/*.md` are never edited (the guard blocks it).
   - Trivial run (`state.trivial` is true): add a line "This was a trivial run: the grill and design review phases were skipped by `/eh:start --trivial`." near the top of `pr.md` so the reviewer sees it.
3. Next steps for the user (the harness does none of them): review the changes, commit, push, open the PR with `pr.md` as the description, and run `/eh:clean <id>` after the merge.
4. `state.mjs transition DONE --reason "finished"`. This clears the active run.
