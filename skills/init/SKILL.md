---
name: init
description: One-time setup that makes an Electron repo ready for the Electron Agent Harness (config, AGENTS.md, coding rules, ESLint preset if the repo uses ESLint, grill checklist, secrets deny rules, code index).
disable-model-invocation: true
---

# /eh:init

Make this repo harness-ready without guessing its structure. Every proposal you make is confirmed by the user with AskUserQuestion before it is written. Never commit, push or create branches: the user reviews and commits what init writes.

Scripts live in `${CLAUDE_PLUGIN_ROOT}/scripts`. Run them with `node`, from the repo root. Templates live in `${CLAUDE_PLUGIN_ROOT}/templates`.

Scratch files (rule snapshots, command output, anything init writes only for itself) go in `.eh/init/` and nowhere else. Never create a file in the repo that this skill does not list.

## 0. Start

1. Confirm the working directory is the root of a git repo (`git rev-parse --show-toplevel`). If not, stop and say so.
2. If `eh.config.json` already exists, ask: "Re-run init and update the existing setup?" Options: Update / Stop. On Update, every step below shows the current value next to the proposal.
3. Add `.eh/` to `.gitignore` (if missing) before writing anything else, so scratch files never show up as untracked changes.

## 1. Code index

1. Run `node ${CLAUDE_PLUGIN_ROOT}/scripts/deps.mjs status`.
2. Not registered: tell the user init will download codebase-memory-mcp at the pinned version from its public GitHub release, check its SHA-256 against the pinned value, extract only the binary (never its installer, which would add its own hooks and skills), register it as a user-level MCP server and turn on auto-indexing. Ask: Install / Stop. On Install run `deps.mjs install`.
3. Registered with another version: explain that every copy on one machine must be the same build, and ask: Switch to the pinned version / Stop. On Switch run `deps.mjs install --replace`.
4. If the codebase-memory MCP tools are not in your tool list (fresh install in this session), use the CLI form for the rest of init: `"<binary>" cli <tool> '<json-args>'` (binary path from `deps.mjs status`).
5. Index the repo (`index_repository` with the repo root), poll `index_status` until ready, then `node ${CLAUDE_PLUGIN_ROOT}/scripts/index-check.mjs record` to pin the commit the index was built against — later runs diff against it to catch branch switches. Indexing runs in the background; queries before it is ready return nothing.

## 2. Processes

1. Find, using the graph first and file reads second:
   - the main entry (`package.json` `main`, or the bundler's main entry),
   - where `BrowserWindow` is created,
   - every preload script (`webPreferences.preload`),
   - the renderer root (bundler renderer entry, `index.html`).
2. Propose glob lists for `main`, `preload`, `renderer`. When one sits inside another (for example `src/main/preload.ts` inside `src/main/**`), exclude it with a `!` glob from the outer list. Shared code used by several processes may get its own key (for example `shared`).
3. Show the proposal with the evidence (file:line) for each entry, and ask: Accept / Adjust.

## 3. Modules

The harness never auto-picks modules. It gathers evidence and the user names them.

1. Collect candidates (graph first, file reads second) and show each with its evidence:
   - **Routes** (any framework): `<Route path=...>`, `createBrowserRouter`, `createHashRouter`, route arrays, file-based routing under `pages/`, `app/`, `routes/`.
   - **Windows**: every `new BrowserWindow(...)` call and its `title` / configured route.
   - **Top-level folders** under the renderer entry.
2. Show candidates as three lists (routes, windows, top-level folders) with `file:line` evidence and ask: "Name the modules for this repo. For each module, give a lowercase-dashed name, which candidates it covers, and the folder globs its code lives in. Shared code (layout, utilities) stays outside the modules."
3. If nothing is found at all, still ask: the user may have a single-window app where the whole renderer is one module (they can name it `app`).
4. Each module gets a `docs` folder path. Default `docs/<name>`, user may override to any path inside the repo (the format inside is fixed; the location is not).

## 4. Commands, tests, language

No dry runs here: the commands are shown with `eh.config.json` in step 7, and `/eh:doctor` checks each one resolves.

1. **Package manager**: read the lockfile (`yarn.lock`, `pnpm-lock.yaml`, `bun.lockb`, `package-lock.json`). Fill `install` with the frozen-lockfile form for that manager.
2. **Language**: `typecheck` is populated only when the repo has `tsconfig.json`. Otherwise leave `typecheck` unset and say "Pure JavaScript: typecheck is skipped." The gate branches on whether the key exists.
3. **Test runner**: the harness is runner-agnostic. Detect what the repo uses by package.json dev deps and config files, in this order:
   - Jest (`jest` dep, `jest.config.*`, `"jest"` key).
   - Vitest (`vitest` dep, `vitest.config.*`).
   - Mocha (`mocha` dep, `.mocharc.*`).
   - Playwright Test (`@playwright/test` dep).
   - Node's built-in (`"test": "node --test ..."` script, `*.test.mjs` files).
   - None of the above: ask the user.

   For the detected runner, pre-fill `unit_files` and `unit_related` with the shape it supports:
   - Jest: `npx jest {files}` / `npx jest --findRelatedTests {files}`.
   - Vitest: `npx vitest run {files}` / `npx vitest related --run {files}`.
   - Mocha: `npx mocha {files}` / `npx mocha {files}` (same; Mocha has no "related" mode).
   - Playwright: `npx playwright test {files}` / `npx playwright test {files}`.
   - node --test: `node --test {files}` / `node --test {files}`.

   Show the proposed commands and ask: Accept / Edit. Any command the user types is kept verbatim.
4. **ESLint**: the repo has it when it has both an ESLint config (`eslint.config.*`, `.eslintrc*`, or `eslintConfig` in package.json) and `eslint` in its dependencies. If not, say so and ask: Install ESLint / Go without it.
   - Install: add `eslint` as a dev dependency with the package manager, plus `typescript-eslint` if the repo has `.ts`/`.tsx` files (ESLint alone cannot parse TypeScript). Create a flat config `eslint.config.mjs` with ESLint's recommended rules (and typescript-eslint's recommended for TS files; turn on JSX parsing if the repo has `.jsx`/`.tsx`). Say that a repo that never ran ESLint will show many errors in existing code; the gate only fails on new ones.
   - Go without it: the repo has no ESLint for the rest of init.
5. **Tests globs**: `tests.unit` = test file globs the runner finds. `tests.support` = mocks, fixtures, snapshots, test setup files and runner config files (locks protect these too). E2E tests are not in the gate; if the user has them, they stay outside these globs and run manually.

## 5. ESLint preset

Skip this whole step when the user chose to go without ESLint (step 4); say "No ESLint in this repo: lint checks are skipped" and move on.

1. Detect the config format: flat (`eslint.config.*`) or legacy (`.eslintrc*` or `eslintConfig` in package.json).
2. Pick one source file per process. Save each file's effective rules before any change: `node ${CLAUDE_PLUGIN_ROOT}/scripts/eslint-check.mjs rules <file> > .eh/init/eslint-before-<process>.json`.
3. Read `${CLAUDE_PLUGIN_ROOT}/templates/eslint-electron-preset.cjs`. For each preset entry, check the saved rules: if the repo already restricts the same import or syntax for that process, skip that entry. Add only what is missing.
4. Copy the preset to the repo root as `eslint-electron-preset.cjs` (trim entries you skipped) and wire it in: legacy config gets one `overrides` block per process (`files` = that process's globs, `excludedFiles` = its `!` globs); flat config gets one block per process (`files` = its globs, `ignores` = its `!` globs). The preset's `files` entries cover both `.js`/`.jsx` and `.ts`/`.tsx`, so it applies to JavaScript-only repos too. When the repo already configures `no-restricted-imports` or `no-restricted-syntax` for the same files, merge the option lists into one entry: a later block replaces an earlier one entirely, which would silently drop the repo's own restrictions. Merge only from rules that are on (severity warn or error) in the saved rules. A rule that is off can still carry options (for example Airbnb's `for..of` ban under `no-restricted-syntax`); those are inactive, and copying them into an enabled entry would switch them on.
5. Save the rules again to `eslint-after-<process>.json` and run `eslint-check.mjs compare <before> <after>` for each process. It must pass: never remove or weaken an existing rule.
6. Run `lint_files` on each process's files and report how many new violations the preset finds. They are existing code: a run's gate reports one only when the run changes its line, and then the run fixes it. Ask: Keep the preset / Drop it.

## 6. PR provider and models

1. **PR provider**: run `git remote get-url origin`. Map hosts:
   - `github.com` → `github`.
   - `gitlab.com` or any URL with `/gitlab` in the host → `gitlab`.
   - no remote, or a host not in that list → `none`, and ask the user to pick one if they want `/eh:pr-fix` support.
   If several remotes point to different hosts, ask which to use. Store under `pr_provider`.
2. **Model map**: propose a per-agent model map based on task shape, then show it in **one** dialog for user confirmation or per-row edit. Default picks:
   - `eh-test-writer`: a strong model (deterministic tests from acceptance criteria).
   - `eh-implementer`: a strong model (hard reasoning over the diff and locked tests).
   - `eh-code-reviewer`: a strong model (fresh-eyes review against design and rules).
   - `eh-design-lens`: a strong model (design review through four lenses).
   - `eh-impl-readiness`, `eh-codebase-details`: medium (design reviewers).
   - `eh-docs-updater`: fast model (mechanical architecture/decisions updates).

   Present as a table in a single AskUserQuestion with options "Accept all" / "Edit one row" / "Set all to inherit". If the user picks "Edit one row", ask for the row and the new model, then re-show the table.

## 7. Repo files

Write these, showing each before writing:

1. `eh.config.json` from `templates/eh.config.json` with the confirmed values. Ask for `ticket_pattern` (or none) and `worktree_dir`. Keep the template's `limits` as they are; do not ask about them. Fill `pr_provider` (step 6.1) and `models` (step 6.2). Then run `node ${CLAUDE_PLUGIN_ROOT}/scripts/check-config.mjs`; fix until it prints OK.
2. `grill-checklist.md`: copy `templates/grill-checklist.md` to the repo (default location `docs/grill-checklist.md`; ask for a different path if the user prefers). This file is the authoritative source for what the grill always asks — every built-in question is in it, visible to the team. Show the file before writing. If one already exists, show a diff and ask: Replace / Keep existing / Merge (add missing built-ins, keep the team's additions).
3. `AGENTS.md` from `templates/AGENTS.md`, at most 100 lines. Without ESLint, non-negotiable 5 reads "Run the gate (typecheck when TS, affected tests) before claiming done", and the commands list ends with "No ESLint in this repo: lint checks are skipped." If `CLAUDE.md` has content other than `@AGENTS.md`, move that content into `AGENTS.md` under `## Project notes` (keep its wording). If `AGENTS.md` already exists, the template owns every section it defines: write those from the template, never from the old file. Keep from the old file only content the template does not cover, under `## Project notes`, and show what was kept. If the result passes 100 lines, ask which parts move into `docs/`.
4. `CLAUDE.md`: exactly `@AGENTS.md` (an import, not a symlink: symlinks need admin rights on Windows).
5. `docs/CODING_RULES.md` from the template. If one exists, add only missing entries and keep existing R-ids. A rule enforced by a plugin rule (its name has a `/`, like `react-hooks/rules-of-hooks`) that the repo's ESLint doesn't load or turn on: set it to `Enforced by: review` and say so. Without ESLint, set every `Enforced by: eslint:...` (with or without `+ review`) to `Enforced by: review` (the code reviewer checks them) and add under the title: "This repo has no ESLint; every rule is checked in review." Ask whether the repo has rules of its own to add now.
6. **Secrets**: start from this default set and add any extra files you find in the repo (local databases, data dumps, tracked key material):
   - `.env*`
   - `**/*.pem`, `**/*.key`, `**/*.p12`, `**/*.pfx`
   - `**/credentials*.json`, `**/credentials*.yaml`, `**/credentials*.yml`
   - `**/*secret*`, `**/*token*`
   - `**/.aws/**`, `**/.gcp/**`, `**/.ssh/**`, `**/id_rsa*`
   - `**/*.sqlite`, `**/*.sqlite3`, `**/*.db`
   - any file in the repo that looks like a dump (`*.sql`, large `*.ndjson`, `*.csv` under a data folder)

   Show the full list and ask: Accept / Add / Remove entries. Store them in `secrets` and add `Read(./<glob>)` to `permissions.deny` in `.claude/settings.json` (merge; keep existing entries).
7. Shared files: run `git check-ignore --no-index -v` on `AGENTS.md`, `CLAUDE.md`, `eh.config.json`, `docs/CODING_RULES.md`, `.claude/settings.json`, `eslint-electron-preset.cjs`, the grill checklist file and one file in each module's docs folder. For each one that is ignored, show the `.gitignore` line and propose a change that un-ignores it and nothing more (for example `.claude` becomes `.claude/*` plus `!.claude/settings.json`, so `settings.local.json` stays ignored). Ask: Apply / Leave it. Say that those lines may be in the repo on purpose and that the team has to agree on the change.
8. Delete the scratch folder `.eh/init/`.

## 8. Report

1. Run `node ${CLAUDE_PLUGIN_ROOT}/scripts/doctor.mjs` and show the result.
2. List the modules without valid docs. Say: the first run that touches one of them stops at the docs check and offers to draft them.
3. List every file init created or changed (`git status --short`), and remind the user to review and commit them. Init does not commit.

Done when doctor has no failures apart from missing module docs.
