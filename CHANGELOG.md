# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

Planned as 0.2.0. Ports the guardrail, gate, rollout and docs work from the internal harness this one was forked
from; its knowledge-source features are not included.

### Added
- **Phase changes need evidence** (`scripts/evidence.mjs`): `state.mjs transition` refuses to move on until the step's
  output exists: a final decisions file before DRAFT, a checked design review (every finding resolved before
  APPROVAL), an approved design before TESTS_FIRST, `locks.json` before IMPLEMENT, a passing gate
  before CODE_REVIEW, a clean code review before DOCS_UPDATE / REPLIES. The error names the command that produces the
  missing piece.
- **A passing gate counts only for the code it checked**: a source or test change after the gate blocks CODE_REVIEW
  and the step after it until the gate runs again.
- **Deleted existing tests fail the gate** unless the user approved the deletion; `pr.md` lists every existing test
  the run changed or deleted, with line counts and removed assertions.
- **Proof the locked tests ran**: with Jest or Vitest, a locked or changed test file that reports no test fails the
  gate.
- **`pr.md`**: a Gate section (last round, each check, new failures), a Test locks section (first lock and every
  re-lock), and a bold warning when code changed after the last gate.
- **`gate.command`**: the GATE phase can run the repository's own lint, typecheck and test scripts (one command, or one
  per check). See [`docs/gate-command.md`](docs/gate-command.md).
- **`min_harness_version`**: the config can require a newer plugin; an older one refuses to start a run with one line
  naming both versions and the update command, and `/eh:doctor` fails with it.
- **Stale code index detection** (`scripts/index-check.mjs`): SETUP and PR triage diff the commit the index was built
  at against HEAD, check the changed files and start a background re-index when they are stale. The index commit is
  recorded only after the re-index reports `succeeded`.
- **One decisions file per run**: new decisions go to `docs/<module>/decisions/<run-id>.md` with ids `<run-id>/D-n`.
  `DECISIONS.md` is frozen; a decision's status is computed from `Supersedes:` lines. A second run of a ticket whose
  earlier run left a decisions file gets the next free id (`EH-12-2`).
- `/eh:doctor` lists config warnings, the plugin version against `min_harness_version`, whether each gate command
  resolves, and a targeted fix for each docs problem.
- CI runs every `tests/*.test.mjs` file.

### Changed
- **The gate has no baseline; it checks the lines the run changed.** An ESLint or TypeScript error on a line the run
  added or changed (from `git diff -U0 <base_commit>`; a new file is all changed lines) fails the gate, even when it was
  there before: the run touched the line, so it fixes it. Errors on other lines, and in files the run did not touch,
  are not checked; the pull request's CI compares whole projects. A test that fails twice fails the gate (an existing
  test that passes on the re-run is still listed as flaky). `baseline.mjs`, the SETUP and TRIAGE background typecheck
  and the TESTS_FIRST / SPEC baseline step are gone, and `baseline.json` is no longer needed before IMPLEMENT.
- **The typecheck checks only the changed files** when `commands.typecheck` is a plain `tsc` run: the repo's own
  TypeScript loads the program and type-checks just those files (`tsc-changed.mjs`), with the tsconfig's own errors and,
  when declarations are on, declaration errors, as `tsc --noEmit` reports them. On a 2,600-file project, 8 changed files
  took 17 to 45 s against 2.7 to 3.6 minutes for the whole project (the range is machine load); the time grows with the
  number of changed files. Any other typecheck command (a package script, `vue-tsc`, project references) still runs on
  the whole project whenever any file changed, and its errors are placed on the changed files (paths printed from a
  package folder or behind a workspace prefix included) and filtered to the changed lines.
- **The implementer checks types the same way** (`check-changed.mjs`), instead of a whole-project typecheck per attempt.
- `base_commit` is fixed once the run reaches TESTS_FIRST or IMPLEMENT (it was: once `baseline.json` existed).
- **The guard checks shell commands too**: writes, moves and deletes of locked tests, run control files and the
  config (redirects, `tee`, `sed -i`, `mv`, `rm`, `git checkout`, `Set-Content`, ...), and reads of files a subagent may
  not see. Commands are split on `;`, `&&`, `||`, `|` and a single `&`, ignoring separators inside quotes.
- **Git and GitHub writes are blocked during a run**: commit, push, pull, merge, rebase, reset, clean, switch, branch
  checkout, stash, branch and tag changes, and `gh pr create/merge/checkout` or `gh api` writes. Read-only commands work.
- **Run control files** (`state.json`, `locks.json`, gate results) are written only by the
  harness scripts. The code review report, `red.md` and `checklist.md` are written only by their owner.
- **Only the main session runs the commands that change a run** (`state.mjs init/set/transition/override`,
  `locks.mjs lock/relock`, `worktree.mjs`, `pr-fix.mjs start`, `gate.mjs`), even when the subcommand is
  quoted or comes after an option.
- **The plugin's own files are read-only during a run** (only when the plugin lives outside the repo).
- **A broken, renamed or deleted config no longer switches the guard off**: it locks down until the config is fixed.
- **Unknown config keys are warnings**, not errors; a wrong value on a known key is still an error.
- **Review reports**: a blocker or major finding without a location or reference is an error the reviewer fixes;
  only a minor one is dropped.
- `state.mjs set` can't change the run's `type` or `trivial` flag, nor `base_commit` once the run reaches TESTS_FIRST;
  turning the guard off or on is logged as an override.
- Locking again keeps the first lock time and records which files changed.
- `ARCHITECTURE.md` points at code by file and name, never by line number; `check-docs.mjs` fails on line references.

### Fixed
- Scripts started through a symlink, a Windows junction or `subst` drive, or a different drive-letter case no longer
  exit 0 silently (`isMain` compares real paths). `gate.mjs` started that way looked like a pass.
- Gate files sort by round number: `gate-r10` is newer than `gate-r9`.
- A same-size edit made in the same second as the index snapshot is no longer missed by round-to-round diffs.
- A repo gate command that is killed or can't start reports "could not run", not "found new failures".
- Changed-file lists handle non-ASCII paths and list both names of a renamed file.
- `state.mjs init` prints the run's real first phase and no git error in a repo without commits.

## [0.1.0] - 2026-11-29

### Added
- First public release of the Electron Agent Harness (`eh`).
- Commands: `/eh:init`, `/eh:start`, `/eh:resume`, `/eh:status`, `/eh:abort`, `/eh:clean`, `/eh:doctor`, `/eh:pr-fix`, `/eh:docs`.
- `--trivial` flag on `/eh:start` skips the grill and design review for small, well-scoped changes.
- `pr_provider` config field with pluggable adapters (`github` built-in; `gitlab` stub).
- Repo-owned grill checklist (`docs/grill-checklist.md` by default) that replaces the internal template as the source of truth.
- First-class support for pure JavaScript repos alongside TypeScript (the gate skips typecheck when no `tsconfig.json` is present).
- Framework-agnostic module detection at init: the user names modules from candidate evidence (routes, windows, top-level folders).
- Runner-agnostic test commands: Jest, Vitest, Mocha, Playwright, `node --test` are detected to pre-fill `unit_files` / `unit_related`; any command is accepted.
- Broader default secret deny-globs (keys, tokens, AWS/GCP/SSH credentials, local databases).
- Apache-2.0 license.

[Unreleased]: https://github.com/salmanghauri7/Electron-Harness/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/salmanghauri7/Electron-Harness/releases/tag/v0.1.0
