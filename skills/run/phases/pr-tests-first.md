# TESTS_FIRST (pr-fix run)

Goal: each bug has a test that fails on today's code, each test comment is done, and every test is locked before the implementer starts. The baseline was taken at SPEC; `baseline.json` must exist (if it is missing and no code changed yet, run `baseline.mjs` first).

## First time in this phase

1. Spawn `eh:eh-test-writer`. Brief: the spec path as the design, the touched modules' `ARCHITECTURE.md`, `docs/CODING_RULES.md`, the `unit_files` command, `paths.red`, and: "This is a pr-fix spec: follow the Expect column and the Test changes section."
2. On return, check it yourself with `unit_files` on every new or changed test file:
   - `red` ACs: fail, and on an assertion (not on imports, syntax or setup).
   - `green` ACs and Test changes: pass.
   - `red.md` covers every AC whose level is not `manual`.
   If one of these fails for a reason the agent can fix, send it back once with the exact problem.
3. **Expected green, came out red** (listed in `red.md` under "Expected green, red"): today's code fails a test the reviewer asked for, so it is a bug. Show the test and the failure. Ask: It's a bug, fix it in this run (`state.mjs transition SPEC --reason "AC-n is a bug"`, amend mode: the AC becomes `red`, the plan gets the fix) / The test is wrong (send the test writer back with that ruling).
4. **Untestable** (`RESULT: untestable`): ask per AC: Make it a manual check / Drop the AC and reply to the reviewer why. Both amend the spec: `state.mjs transition SPEC --reason "untestable AC-n"`.
5. **Existing tests changed or deleted** (the spec's Test changes included): when the test writer changed or deleted a test or support file that existed before the run (`git diff --name-status <base_commit>`: `M` or `D` on one), show the user the diff of each and ask Approve / Redo. Redo: send the test writer back with the user's reason.
6. `locks.mjs lock`. Only Test changes to mocks or fixtures, or every AC manual: `locks.mjs lock --no-tests`. Show how many files are locked.
7. `state.mjs transition IMPLEMENT --reason "tests ready and locked"` and continue.

## Back here after an amended spec, or from IMPLEMENT (test dispute)

Same as `tests-first.md` in this folder: "Back here after an amended design" (the test writer works only on the ACs the amendment names, the user approves the diff of any previously locked file, then `locks.mjs lock`) and "Back here from IMPLEMENT (test dispute)". Read only that section of it.
