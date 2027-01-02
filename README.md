# Electron Agent Harness

A Claude Code plugin that takes an Electron frontend change from a one-line prompt to a reviewed, tested, documented change on your branch.

```
/eh:start NOTE-142 search ignores CJK characters
```

EH grills you until nothing is assumed, writes a design, has it reviewed by fresh agents, writes failing tests first and locks them, implements until they pass, checks the result with a deterministic gate, gets a fresh-eyes code review, updates the module docs and drafts the PR description.

**It never commits, pushes, merges or creates branches.** You review and commit every step. During a run, a path guard blocks those git and gh commands for every agent.

## Why

Coding agents fail in predictable ways. EH closes each gap with a mechanism, not a prompt:

| Problem | What EH does |
|---|---|
| Agent guesses what you meant | **Grill** phase: every intent question goes to you, and the answers are recorded |
| Author reviews own work | Design and code reviewers are **fresh subagents** that never see the chat |
| Tests bent to fit the code | Tests are written **first**, then **locked** |
| "Works on my machine" | **Gate** runs lint, typecheck and tests on what the run changed; every error on a changed line must be fixed |
| Knowledge lost after the run | **Docs** phase folds decisions back into `docs/<module>/` |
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
| **DOCS_CHECK** | Finds the modules the prompt touches and checks their docs exist | Confirm modules |
| **SETUP** | Optional git worktree; records the start commit | Name the branch (worktree only) |
| **GRILL** | Asks about intent, edge cases and scope | Answer |
| **DRAFT** | Writes the design with acceptance criteria and a test plan | — |
| **DESIGN_REVIEW** | Parallel fresh-eyes reviewers check readiness, codebase fit and Electron boundaries | — |
| **RESOLVE / APPROVAL** | Applies clear fixes; brings behaviour or scope changes to you | Decide, approve |
| **TESTS_FIRST** | Turns every acceptance criterion into a failing test, then locks the tests | Commit the red tests |
| **IMPLEMENT** | Makes the locked tests pass with minimal code | — |
| **GATE** | Lint and typecheck on the changed files (errors on changed lines count, old ones included), related and locked tests | — |
| **CODE_REVIEW** | Fresh reviewer checks the diff against the design and coding rules | — |
| **DOCS_UPDATE** | Updates each touched module's `ARCHITECTURE.md` and decisions | Commit the docs |
| **FINISH** | Writes `pr.md` | Commit, push, open the PR |

Run state lives in files, so `/eh:resume` picks up in a new session, after a crash or after compaction.

## Requirements

- Claude Code 2.1.326+
- Node 20+ (no npm packages needed)
- git 2.40+
- [codebase-memory-mcp](https://github.com/DeusData/codebase-memory-mcp) 0.12.1 (installed in step 2 below)

## Setup

### 1. Install the plugin

Inside Claude Code:

```
/plugin marketplace add https://github.com/salmanghauri7/Electron-Harness
/plugin install eh@electron-harness
```

### 2. Install codebase-memory-mcp

In a terminal, replacing `0.1.0` with your installed plugin version (`/plugin` shows it):

```
node ~/.claude/plugins/cache/electron-harness/eh/0.1.0/scripts/deps.mjs install
```

It downloads the pinned build, verifies its SHA-256 and registers it as an MCP server. Restart Claude Code afterwards.

**Important:** if a different codebase-memory-mcp version is already registered, the script stops. Add `--replace` to switch to the pinned one.

### 3. Set up the repo

Once per repo, run `/eh:init` in Claude Code. It confirms your processes, modules, test commands and secrets, then writes `eh.config.json`, `AGENTS.md`, `docs/CODING_RULES.md` and the grill checklist. Commit them so the team shares one config (full example: [`templates/eh.config.json`](templates/eh.config.json)).

Then on any machine:

```
/eh:doctor                         # should be all green; each failure shows its fix
/eh:start <what to build or fix>
```

On a first session, doctor may warn "code index: not indexed yet". That's fine: it indexes in the background and the run waits for it.

## Commands

| Command | What it does |
|---|---|
| `/eh:init` | One-time repo setup: config, `AGENTS.md`, coding rules, grill checklist, code index. Safe to re-run. |
| `/eh:doctor` | Health check; every failure comes with its fix. |
| `/eh:start [--worktree] [--trivial] <prompt>` | Starts a run. A ticket id in the prompt becomes the run id. `--worktree` runs it in a separate worktree; `--trivial` skips the grill and design review. |
| `/eh:docs <module>` | Rebuilds a module's `ARCHITECTURE.md` from the current code. |
| `/eh:pr-fix [--worktree] [--all] <PR#>` | Fixes the review comments on an open PR (see below). |
| `/eh:resume` | Continues the active run from its saved phase. |
| `/eh:status [--report]` | Shows the current run; `--report` adds metrics across all runs. |
| `/eh:abort [--cleanup]` | Ends the run; `--cleanup` also removes its worktree. |
| `/eh:clean <run-id>` | After merge or abort, removes the run's worktree, code index and files. Never deletes branches. |

One active run per checkout. Use `--worktree` to run several in parallel.

```
/eh:start NOTE-142 search ignores CJK characters              # fix, run id NOTE-142
/eh:start --worktree add Markdown export to the notes list    # feature, in a worktree
```

## Fixing PR review comments

```
/eh:pr-fix 412
```

Pulls the unresolved review comments on PR #412, checks each against the code and picks the lightest safe path:

| Kind | Example | Path |
|---|---|---|
| minor | eslint error, naming | implement → gate → review |
| bug | "this breaks on an empty list" | red test first → implement → gate → review |
| test | "add a case for X" | test writer → gate → review |
| rework | "redo this with the export service" | becomes a follow-up `/eh:start` run |
| question / info | "why X?", approval | reply only / nothing |

- **You approve every comment's plan** before any code changes.
- **Verify, don't obey:** when the code shows a reviewer is wrong, EH shows the evidence and suggests leaving it.
- **Replies are drafted, never posted:** they land in `.eh/runs/pr-<n>/replies.md`. Push first, then post them.

Needs `gh` logged in and the PR branch checked out and clean (or use `--worktree`).

## Agents

| Agent | Role |
|---|---|
| `eh-test-writer` | Turns every acceptance criterion into a failing test |
| `eh-implementer` | Makes locked tests pass with minimal, reused code |
| `eh-code-reviewer` | Fresh-eyes code review against design and rules |
| `eh-design-lens` | Design review for Electron boundaries, testability, consistency and root cause |
| `eh-impl-readiness`, `eh-codebase-details` | Design review: is it implementable, does it match the codebase |
| `eh-docs-updater` | Writes and updates module architecture docs |

## Repo layout

```
.claude-plugin/   plugin.json (name, version), marketplace.json
skills/           user commands; skills/run/ holds the orchestrator and phase files
agents/           harness agents (eh-*)
hooks/            session notice, path guard, subagent output check
scripts/          state machine, validators, gate, locks, worktree, PR providers
templates/        files /eh:init writes into a repo
vendor/           design-drafting and implementer-ruleset code reused internally
tests/            node --test suites
```

## License

Apache-2.0. See [`LICENSE`](LICENSE). Third-party components in `vendor/` keep their own licenses; see each folder's `VENDORED.md`.
