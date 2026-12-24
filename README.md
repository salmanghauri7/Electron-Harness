# Electron Agent Harness

A Claude Code plugin that takes an Electron frontend change from a one-line prompt to a reviewed, tested, documented change on your branch.

```
/eh:start NOTE-142 search ignores CJK characters
```

EH grills you until nothing is assumed, writes a design, has it reviewed by agents that never saw your conversation, writes failing tests first and locks them, implements until they pass, proves it with a deterministic gate, gets a fresh-eyes code review, updates the module docs, and hands you a PR description.

**It never commits, pushes, merges or creates branches.** You review and commit every step. The path guard enforces this: during a run, the git and gh commands that commit, push, merge, reset, change branches or write to GitHub are blocked for every agent and for the orchestrator itself.

## Why

Coding agents fail in predictable ways: they guess intent, review their own work, weaken tests to make them pass, and leave no record of why. EH closes each of those gaps with a mechanism, not a prompt:

| Problem | What EH does |
|---|---|
| Agent guesses what you meant | **Grill** phase: every intent question goes to you; answers are written down as G-entries |
| Author reviews own work | Design and code reviewers run as **fresh subagents** that can't see the prompt, the grill or the chat |
| Tests bent to fit the code | Tests are written **before** the code, then **locked**; the path guard blocks edits and the gate re-checks them |
| "Works on my machine" | **Gate** compares lint, typecheck and tests against a baseline taken before any change |
| Knowledge lost after the run | **Docs** phase folds decisions and architecture back into `docs/<module>/` for the next run |
| Runaway loops | Every loop has a **round cap**; when it's hit, you decide |

## How a run works

```mermaid
flowchart LR
  A[DOCS_CHECK] --> B[SETUP] --> C[GRILL] --> D[DRAFT] --> E[DESIGN_REVIEW] --> F[RESOLVE] --> G[APPROVAL]
  F -. another round .-> E
  G --> H[TESTS_FIRST] --> I[IMPLEMENT] --> J[GATE] --> K[CODE_REVIEW] --> L[DOCS_UPDATE] --> M[FINISH] --> N((DONE))
  J -. fail .-> I
  K -. findings .-> I
  I -. design wrong .-> D
```

| Phase | What happens | You do |
|---|---|---|
| **DOCS_CHECK** | Finds the modules the prompt touches (via the code graph) and checks their docs exist and are valid. No docs, no work. | Confirm modules; approve drafted docs if missing |
| **SETUP** | Optional git worktree on a branch you created; starts the baseline typecheck. | Name the branch (worktree runs only) |
| **GRILL** | Asks every question about intent, edge cases and scope. Writes `<id>-decisions.md`. | Answer |
| **DRAFT** | Writes the design (EGM procedure) with acceptance criteria and a test plan. Every statement traces to a decision. | — |
| **DESIGN_REVIEW** | Parallel fresh-eyes reviewers: implementation-readiness, codebase-details, and harness lenses (Electron boundaries, testability, consistency, root cause for fixes). | — |
| **RESOLVE / APPROVAL** | Clear fixes applied silently; anything that changes behaviour or scope comes to you. | Decide findings, approve the design |
| **TESTS_FIRST** | Baseline taken. Test writer turns every AC into a test that fails on an assertion. Tests, mocks and fixtures are locked. | Commit the red tests |
| **IMPLEMENT** | Implementer makes the locked tests pass, minimal code, reusing what exists. | — |
| **GATE** | Deterministic: locked tests unchanged, lint on changed files, full typecheck, related tests. Only *new* failures count. | — |
| **CODE_REVIEW** | Fresh reviewer judges the diff against the design and coding rules, with `file:line` evidence. Round 2+ reviews only the delta. | — |
| **DOCS_UPDATE** | Updates `ARCHITECTURE.md` for every touched module and writes the run's `decisions/<run-id>.md` in each module that gets a durable decision. `DECISIONS.md` is never edited. Can't be skipped. | Commit the docs |
| **FINISH** | Bundles review reports, writes `pr.md` (ACs with their tests, existing tests the run changed or deleted, manual checks, overrides, flaky tests). | Commit, push, open the PR |

Runs survive anything: state lives in files, so `/eh:resume` picks up in a fresh session, after a crash or after compaction.

## Requirements

- Claude Code 2.1.326+
- Node 20+ (no npm packages needed; scripts use Node built-ins only)
- git 2.40+
- [codebase-memory-mcp](https://github.com/DeusData/codebase-memory-mcp) 0.12.1, the code index every phase searches through. One-time install per machine, see step 2 below.

## Setup

Three steps the first time, on each machine; `/eh:init` is a one-time per-repo step the whole team shares.

### 1. Install the plugin

Inside Claude Code:

```
/plugin marketplace add https://github.com/electron-harness/eh
/plugin install eh@electron-harness
```

### 2. Install codebase-memory-mcp

In a terminal (not inside Claude Code), from the plugin's install folder. Replace `0.1.0` with the plugin version you installed (`/plugin` shows it). The command is the same on Windows, macOS and Linux:

```
node ~/.claude/plugins/cache/electron-harness/eh/0.1.0/scripts/deps.mjs install
```

(On Windows PowerShell `~` expands via `$HOME`; the path shape is identical.)

The script downloads the pinned build from GitHub, verifies its SHA-256, extracts only the binary, registers it as a user-level MCP server and turns on auto-indexing.

**Important:** if you already have a different codebase-memory-mcp version registered, the script stops. Every copy on one machine must be the same build; add `--replace` to switch to the pinned one.

Restart Claude Code afterwards so it picks up the new MCP server.

### 3. Set up the repo (first time per repo)

Open Claude Code in your Electron repo and run `/eh:init`. It asks you to confirm the processes, modules, test commands, PR provider, model map and secret deny-globs, then writes `eh.config.json`, `AGENTS.md`, `docs/CODING_RULES.md`, the grill checklist, and (if you want it) an ESLint boundary preset. It never commits: you review and commit what it writes so the whole team shares the config.

Then on any machine:

```
cd your-electron-repo
claude
/eh:doctor         # everything should be green; each failure shows its fix
/eh:start <what to build or fix>
```

On your first session in the repo, doctor may warn "code index: not indexed yet". That's fine: it indexes in the background on session start, and a run's SETUP phase waits for it to finish.

## Commands

| Command | What it does |
|---|---|
| `/eh:init` | One-time repo setup. Finds your processes (main/preload/renderer), lets you name the modules, fills test/lint/typecheck commands, writes config, `AGENTS.md`, coding rules, the grill checklist, ESLint preset (if the repo uses ESLint), secret deny rules, and builds the code index. Every proposal is confirmed before writing. Safe to re-run. |
| `/eh:doctor` | Health check. Every failure comes with its fix; offers to apply fixes that touch only harness files. |
| `/eh:start [--worktree] [--trivial] <prompt>` | Begins a run. A ticket id matching `ticket_pattern` becomes the run id (with a `-2`, `-3`, ... suffix when an earlier run of the ticket already has a module `decisions/<id>.md`); otherwise a slug from the prompt. Fix vs feature is decided from the prompt. `--worktree` runs it in a separate git worktree. `--trivial` skips the grill and design review for small, well-scoped changes (tests-first, implement, gate and code review still run). |
| `/eh:docs <module>` | Rebuilds `ARCHITECTURE.md` for one module from the current code. Never touches `DECISIONS.md`. For first-time setup and the occasional refresh. |
| `/eh:pr-fix [--worktree] [--all] <PR#>` | Fixes the review comments on an open PR (see [Fixing PR review comments](#fixing-pr-review-comments)). Needs the configured `pr_provider` (currently `github` via `gh`) logged in, and the PR branch checked out, up to date and clean (or `--worktree`). `--all` also takes review summaries and conversation comments older than the PR's last commit. |
| `/eh:resume` | Continues the active run from its saved phase. If you turned the guard off to fix things by hand, it shows any changed locked tests, re-locks the ones you keep and turns the guard back on. |
| `/eh:status [--report]` | Current run (phase, rounds, guard). `--report`: metrics across all runs (rounds, overrides, flaky tests). |
| `/eh:abort [--cleanup]` | Ends the run. Files stay as they are. `--cleanup` also removes its worktree. |
| `/eh:clean <run-id>` | After merge or abort: removes the worktree, its code index and `.eh/runs/<id>/`. Never deletes branches. |

One active run per checkout. Use `--worktree` to run several in parallel.

### Examples

```
/eh:start NOTE-142 search ignores CJK characters              # fix, run id NOTE-142
/eh:start --worktree add Markdown export to the notes list    # feature, in a worktree
/eh:status --report
/eh:abort --cleanup
/eh:clean NOTE-142
```

## Fixing PR review comments

```
/eh:pr-fix 412
```

Pulls every unresolved review thread on PR #412 (plus fresh review summaries and conversation comments), checks each one against the code, and picks the lightest path that's still safe:

| Kind | Example | Path |
|---|---|---|
| minor | eslint error, nested ternary, naming | implement → gate → review |
| bug | "this breaks on an empty list" | red test first → implement → gate → review |
| test | "add a case for X", weak assertion | test writer → gate → review |
| rework | "redo this with the export service" | not here: becomes a follow-up `/eh:start` run with the comment as prompt |
| question / info | "why X?", approval | reply only / nothing |

```mermaid
flowchart LR
  T[TRIAGE] --> S[SPEC] --> TF[TESTS_FIRST] --> I[IMPLEMENT] --> G[GATE] --> R[CODE_REVIEW] --> P[REPLIES] --> D((DONE))
  S -. no test work .-> I
  T -. nothing to fix .-> P
  G -. fail .-> I
  R -. findings .-> I
```

- **You agree to every comment's plan.** Before any code changes, EH shows each comment with how it will handle it (fix this way, red test then fix, follow-up run, reply, nothing) and you pick: as planned, differently, reply instead, or follow-up. Up to 4 comments per dialog. The triage can't close until every comment has your answer recorded, and if the approach has to change later, you're asked again.
- **Verify, don't obey.** When the code shows a reviewer is wrong (the case is already handled, the suggestion breaks a rule or a recorded decision), that question shows the evidence and suggests not changing it. Same for unclear comments: you pick the reading.
- **Same guardrails as a full run.** Baseline before any change, bug tests locked before the fix, gate against the baseline, fresh-eyes code review, round caps. Agents work from a short spec that quotes the comments; they never see the triage or the raw thread.
- **Replies are drafted, never posted.** `.eh/runs/pr-<n>/replies.md` holds an answer per comment with its thread link. Push first, then post them.
- Nothing is written to `docs/`: review fixes don't change design decisions. A comment that does goes to a follow-up run, which updates the docs as usual.

## When EH stops and asks you

- **Questions** always come as a dialog with 2 to 4 concrete options, never as plain text.
- **Round cap hit** (design review, implement): choose *one more round*, *I'll fix it myself* (turns the guard off), *accept as-is* (logged override, shows up in `pr.md`), or *stop the run*.
- **Test dispute**: if the implementer believes a locked test is wrong, you rule on it; only then can the test writer change that one test.
- **Worktree handoff**: open Claude Code in the worktree folder and run `/eh:resume`.

## What ends up in your repo

Committed (you commit them):

```
eh.config.json                        # harness config
AGENTS.md                              # agent guide for the repo
docs/CODING_RULES.md                   # R-NNN rules every agent follows
docs/<module>/ARCHITECTURE.md          # purpose, code map, processes & IPC, data flow, invariants, risks;
                                       #   points at code by file and name, never by line number
docs/<module>/DECISIONS.md             # older decisions D-001 and up; frozen, may be absent
docs/<module>/decisions/<run-id>.md    # one file per run, ids <run-id>/D-n; "Supersedes: <id>" instead of a Status
docs/<module>/designs/<id>.md          # approved design
docs/<module>/designs/<id>-decisions.md   # grill record (G-entries)
docs/<module>/designs/<id>-reviews.md     # all design and code review rounds
```

Not committed (`.eh/` is git-ignored): `.eh/runs/<id>/` holds state, baseline, locks, gate results, red-test evidence, implementer notes, per-round reports and `pr.md`. A `/eh:pr-fix` run keeps everything there: `pr-comments.json`, `triage.md`, `spec.md` and `replies.md`.

## Configuration

`eh.config.json` (written by `/eh:init`, checked by `/eh:doctor`):

| Key | Meaning |
|---|---|
| `ticket_pattern` | Regex; first match in the prompt becomes the run id |
| `processes` | Globs for `main`, `preload`, `renderer`; drives the Electron boundary checks |
| `modules.<name>` | `paths` globs and `docs` folder per module |
| `tests.unit` / `tests.support` | Test file globs, and mocks/fixtures/snapshots that get locked with them |
| `commands` | `install`, `lint`, `lint_files`, `typecheck`, `unit_files`, `unit_related` (`{files}` is substituted). Any runner works; init pre-fills common ones. `typecheck` is set only in TypeScript repos. No build: the harness never runs it. |
| `limits` | `design_review_rounds`, `implement_rounds`, `attempts_per_round` |
| `models` | Per-agent model, e.g. `"eh-test-writer": "sonnet"` |
| `worktree_dir` | Where worktrees go, e.g. `../{repo}-worktrees` |
| `secrets` | Globs agents may never read (also written as deny rules) |
| `grill_checklist` | Path to the team's grill checklist file (default `docs/grill-checklist.md`). The full list of always-asked questions, editable by the team. |
| `pr_provider` | `github` (default; uses the `gh` CLI), `gitlab` (stub) or `none`. Drives `/eh:pr-fix`. |

See [`templates/eh.config.json`](templates/eh.config.json) for a full example.

**Unknown keys** are warnings, not errors (since 0.2.0): `check-config.mjs` and `/eh:doctor` list them, and every run
carries on without them. A wrong value on a known key is still an error that stops the run.

The two keys added in 0.2.0, with examples:

```json
"min_harness_version": "0.2.0",
"gate": { "command": { "lint": "npm run lint", "typecheck": "npm run typecheck", "unit": "npm test" } }
```

- `min_harness_version`: an older plugin refuses to start a run (`/eh:start`, `/eh:pr-fix`) with one line, for
  example `eh.config.json needs harness 0.3.0 or newer; this plugin is 0.2.0. Update it: /plugin marketplace update
  electron-harness, then claude plugin update eh@electron-harness in a terminal, then restart Claude Code.` `/eh:doctor` fails
  with the same line.
- `gate.command`: one command (`"npm run gate"`) or one per check (`lint`, `typecheck`, `unit`); a check left out stays the
  harness's own. The lock check, the locked test files and the stale-result check stay in the harness.
  Details: [`docs/gate-command.md`](docs/gate-command.md).

Without these keys the harness behaves exactly as 0.1.0.

## Guardrails

- **Path guard** (PreToolUse hook): each phase and agent has a write allowlist. Locked tests can't be edited. No tool edits a module's frozen `DECISIONS.md` or another run's `decisions/*.md`; the docs updater's stop check also catches a change made from the shell. Reviewers can't read the run's decisions file (the G-entries) or prompt. During a run, code is searched through the graph, not grep. Shell commands are checked too: subagents can't run the harness commands that change the run, nobody can change a locked test or the run's control files from the shell, and agents can't read their hidden files that way. Nobody runs `git commit`, `push`, `pull`, `merge`, `rebase`, `reset`, `clean`, `switch`, `checkout <branch>` (only `git checkout -- <file>` restores a file), `stash`, branch or tag changes, or the `gh` commands that write to GitHub (`gh pr create`, `gh pr merge`, `gh pr checkout`, `gh api` calls that POST, PUT, PATCH, DELETE or run a GraphQL mutation, ...); read-only git (`status`, `diff`, `log`, `fetch`, `add`) and read-only `gh api` stay allowed. Text is not a command: an `echo` and the arguments of the harness's own scripts (a `--reason`, an override) are not checked for git words. No tool writes the run's control files (state, locks, baseline, gate results): only the harness scripts do. The code review report, the red evidence and the checklist are written only by the agent or script that owns them, and nobody changes the harness's own files during a run. An invalid `eh.config.json` doesn't switch the guard off during a run: reads and the orchestrator's repair of the config go through, everything else waits until it is fixed. Shell detection covers the usual forms, not every possible bypass; the gate's lock check is the backstop, and it also catches an existing test that was deleted.
- **Subagent check** (SubagentStop hook): an agent can't finish until its required output exists and is valid. A blocker or major review finding without location or reference is sent back, never dropped.
- **State machine**: phases change only through `scripts/state.mjs`, which refuses illegal transitions and enforces round caps. A transition also needs its evidence (baseline and locks, a passing gate, a clean code review, an approved design) or the user's logged override. A passing gate counts only for the code it checked: a source or test change after it means gating again. With Jest or Vitest, the gate fails a locked test file that reports no test, so a test the runner never picks up can't pass.
- **Session notice** (SessionStart hook): opening Claude Code in a checkout with an active run tells you where it is.
- **Fail open**: if a hook itself crashes, the tool call is allowed and the error shown; the gate's lock check still catches test edits.

## Agents

| Agent | Role |
|---|---|
| `eh-test-writer` | Turns every AC into a failing test |
| `eh-implementer` | Makes locked tests pass; minimal, reused code |
| `eh-code-reviewer` | Fresh-eyes code review against design and rules |
| `eh-design-lens` | Design review through the Electron boundaries, testability, consistency and root-cause lenses |
| `eh-docs-updater` | Baseline architecture docs from code, or folds a finished run into the module docs |
| `eh-impl-readiness`, `eh-codebase-details` | Design review: is the design implementable; does it match what the codebase actually does |

All run as foreground subagents with only the files they need.

## Releasing an update

1. Make the change and run the tests: `node --test tests/scripts.test.mjs tests/run.test.mjs tests/pr-fix.test.mjs`
2. Validate: `claude plugin validate .`
3. **Bump `version` in [`.claude-plugin/plugin.json`](.claude-plugin/plugin.json)** (semver: patch for fixes, minor for new behaviour, major when existing repos must re-run `/eh:init`).
4. Commit and push.
5. Teammates update with `/plugin marketplace update electron-harness`, then `claude plugin update eh@electron-harness` in a terminal
   (or `/plugin`, Installed, eh, Update now), then restart Claude Code. The marketplace refresh alone leaves the
   installed plugin at its old version: third-party marketplaces don't auto-update by default.

**Important:** without a version bump, teammates don't get the change: Claude Code sees the same version and keeps its cached copy.

Add an entry to [`CHANGELOG.md`](CHANGELOG.md) with each version.

## Rolling out a config change

`eh.config.json` is shared by the whole team, but each developer has their own plugin version. A config change that
needs a new harness version goes in this order:

1. **Release the harness** that understands the new key (version bump, changelog entry naming the key).
2. **Everyone updates**: `/plugin marketplace update electron-harness`, then `claude plugin update eh@electron-harness` in a
   terminal, then restart Claude Code. `/eh:doctor` shows the
   installed version once `min_harness_version` is set.
3. **Change the config**, in one commit: the new key, plus `min_harness_version` set to the release from step 1.

What a developer who skipped step 2 sees:

| Their plugin | The config has a key it doesn't know | The config has `min_harness_version` above it |
|---|---|---|
| 0.2.0 or later | A warning; the run carries on without the key | The run refuses to start, with one line naming both versions and the update command; `/eh:doctor` fails |
| 0.1.0 | An error "unknown key": new runs refuse to start and phase transitions fail. Important: during an active run, 0.1.0's path guard switches off on an invalid config, so that run continues unguarded | The same error: these versions don't know `min_harness_version` either |

When to set `min_harness_version`:
- **Set it** when a plugin that ignores the key would check less or decide differently: `gate.command`, and any later
  key the guard, the gate or a phase transition reads.
- **Leave it** for a key that only adds something optional (a warning threshold, a display option): an
  older plugin warns and ignores it.
- **Set it** also when a release changes what runs write to shared files, so an older plugin would undo it: 0.2.0
  (new decisions go to `decisions/<run-id>.md`; 0.1.0 still appends to the frozen `DECISIONS.md`).

Raise `min_harness_version` only together with a config key or a shared-file change that needs it, never just to push
updates.

## Repo layout

```
.claude-plugin/   plugin.json (name, version), marketplace.json
skills/           user commands; skills/run/ holds the orchestrator, phase files and design lenses
agents/           harness agents (eh-*)
hooks/            session start notice, path guard, subagent output check
scripts/          state machine, validators, baseline, gate, locks, worktree, reports, PR providers
templates/        files /eh:init writes into a repo
vendor/           design-drafting and implementer-ruleset code the harness reuses internally
tests/            node --test suites
```

## License

Apache-2.0. See [`LICENSE`](LICENSE). Third-party components bundled in `vendor/` keep their own licenses; see each folder's `VENDORED.md`.
