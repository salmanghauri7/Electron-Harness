# SETUP

Goal: the run works in an isolated, known starting point. The harness never creates branches: the dev does.

## With a worktree (`state.artifacts.worktree_requested` is true and `state.worktree` is null)

1. Ask for the branch name. Say the branch must exist already, must not be checked out anywhere else, and must contain the committed `eh.config.json`.
2. Run `worktree.mjs create --branch <name>`. It creates the worktree in `worktree_dir`, runs `install` and `postinstall` there, and moves the run folder into it.
   - If install fails, show the output. The run stays in this checkout; ask: Retry / Continue without a worktree / Stop.
3. Tell the user: open Claude Code in the printed folder and run `/eh:resume`. Explain why: this session's hooks, project folder and code index still point at the original checkout. Stop.

## In the checkout where the run lives (no worktree, or resumed inside the worktree)

1. `git status --porcelain`: the only changes allowed are module docs written at DOCS_CHECK. Anything else: list it and ask the user to commit or stash it (the harness does neither), then check again.
2. Show the current branch in one line and continue. Ask only when it is the repo's default branch (`git symbolic-ref --short refs/remotes/origin/HEAD`, for example `origin/staging`; with no origin HEAD: `main` or `master`): "Run `<id>` on the default branch `<branch>`?" Run here / I'll switch branches first (stop).
3. Record the start point: `state.mjs set base_commit "<git rev-parse HEAD>"`.
4. `baseline.mjs typecheck --detach`: the whole-project typecheck of the untouched code starts in the background and finishes while the grill, draft and review run (code stays untouched until TESTS_FIRST). Don't wait for it or check on it; TESTS_FIRST picks up its result.
5. Code index for this folder. Note the project name from `index_status` for the `PROJECT:` line of every brief.
   - Not indexed: `index_repository` (`mode: full`), poll until ready, `index-check.mjs record`.
   - Indexed: `index-check.mjs diff`. `stored` null or `changed` empty → `index-check.mjs record`. `changed` null (stored unreachable) → treat as stale. Otherwise `check_index_coverage` with `paths: <changed>`: all fresh → record; any stale (or stale assumed) → `index_repository` (`mode: "fast", async: true`), don't poll, don't record. `record` means "the index is built at HEAD", which is not true yet; if the job fails or is cancelled, a recorded HEAD would hide the changed files from every later run. TESTS_FIRST checks the job once and records only if it succeeded.
   - Fast re-index is filtered, no semantic, returns at once; the graph catches up during GRILL/DRAFT, so don't lean on the graph in GRILL.
6. The rest of the baseline (lint and related tests) is taken at the start of TESTS_FIRST, when the design names the affected files and no code has changed yet.
7. Transition to the next phase and continue:
   - Normal run: `state.mjs transition GRILL --reason "setup done"`.
   - Trivial run (`state.trivial` is true): `state.mjs transition DRAFT --reason "setup done; trivial: skipping grill"`. The decisions file is still created at DRAFT (minimal: prompt + "trivial run: no grill performed").
