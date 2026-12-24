# TESTS_FIRST

Goal: every acceptance criterion is a failing test before any implementation exists, and those tests are locked.

## First time in this phase (no `baseline.json` yet)

1. Code index: `index-check.mjs diff`: when `stored` differs from `head`, SETUP started a background re-index and left the commit unrecorded. Check that job once with `index_repository` (`status: true`, same `repo_path`), no polling: only `succeeded` → `index-check.mjs record`. Any other answer leaves it unrecorded: `queued`, `running`, `failed`, `cancelled`, an error, and `idle` (no job has run in this session, the usual answer when the run resumed in a new session, so nothing shows the re-index finished). The next run diffs from the old commit and checks those files again.
2. `baseline.mjs`: records what already fails (lint and related tests for the files the design's implementation plan names, plus the whole-project typecheck started at SETUP; it waits for that if it is still running). Show the summary it prints. If it refuses because code already changed, show the files and ask the user how to proceed (the harness doesn't revert anything).
3. Spawn `eh:eh-test-writer`. Brief: the design path, the touched modules' `ARCHITECTURE.md`, `docs/CODING_RULES.md`, the `unit_files` command, `paths.red`.
4. On return, check it yourself:
   - `red.md` covers every AC whose test-plan level is not `manual`.
   - Run `unit_files` on the new test files: each AC's tests fail, and on assertions (not on imports, syntax or setup).
   - If either fails, send the agent back once with the exact problem.
5. **Untestable ACs** (`RESULT: untestable`): for each, ask: Make it a manual check (the test plan row becomes `manual`) / Change the AC / Keep it as is (logged override). The first two change the design: `state.mjs transition DRAFT --reason "untestable AC-n"` (amend mode); after re-approval this phase runs again for the remaining ACs.
6. **Existing tests changed or deleted**: when the test writer changed or deleted a test or support file that existed before the run (`git diff --name-status <base_commit>`: `M` or `D` on one), show the user the diff of each and ask Approve / Redo. Redo: send the test writer back with the user's reason. They are listed in `pr.md` too.
7. `locks.mjs lock`. Show how many files are locked (the new tests plus every mock, fixture, snapshot and test config). It refuses when no new test file matches `tests.unit`: if the test writer did write tests, the config globs are wrong, so show the error and ask the user to fix `tests.unit` in `eh.config.json`, then lock again. Only when every AC is `manual`: `locks.mjs lock --no-tests`.
8. Suggested commit (you commit): `test(<module>): failing tests for <id>`.
9. `state.mjs transition IMPLEMENT --reason "tests red and locked"` and continue.

## Back here after an amended design (from APPROVAL, `baseline.json` exists)

Do not take a new baseline. Spawn `eh:eh-test-writer` with the same brief plus: "the design was amended; add or change tests only for these ACs: <list from the amendment's G-entry>". The test writer may edit locked tests in this phase. Check red as above, then show the user the diff of every previously locked file that changed (`locks.mjs verify` lists them) and ask Approve / Redo. On approval: `locks.mjs lock` (re-locks the full set) and transition IMPLEMENT.

## Back here from IMPLEMENT (test dispute)

The user agreed a locked test is wrong. Spawn `eh:eh-test-writer` with the same brief plus: the test name, the user's ruling, and "change only this test". Check it is still valid red (or now correct), show the user the diff of that test, and ask Approve / Redo. On approval: `locks.mjs relock <file>`, then transition IMPLEMENT.
