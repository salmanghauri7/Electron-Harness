---
name: start
description: Begin a Electron Agent Harness run from a prompt (feature or fix). Usage /eh:start [--worktree] [--trivial] <what to build or fix>
argument-hint: "[--worktree] [--trivial] <prompt>"
disable-model-invocation: true
---

# /eh:start

Arguments: `$ARGUMENTS`

1. Run `node ${CLAUDE_PLUGIN_ROOT}/scripts/check-config.mjs`. If it fails, show the errors and stop (fix with /eh:init).
2. Run `node ${CLAUDE_PLUGIN_ROOT}/scripts/status.mjs`. If a run is active in this checkout, say which and stop: one run per checkout (/eh:resume or /eh:abort it).
3. Parse the arguments:
   - `--worktree`: run in a separate git worktree.
   - `--trivial`: for a small, well-scoped change (a typo, a rename, a one-line fix). Skips the grill and design review phases. Tests-first, implement, gate and code review still run; locks still apply. Use it rarely — the grill and design review are what make the harness worth running. The run's `pr.md` records the skip.
   - The remaining arguments form the prompt. An empty prompt: ask for it and stop.
4. Run id:
   - If `ticket_pattern` in `eh.config.json` matches the prompt, the first match is the ticket and the run id.
   - Otherwise no ticket: make a short kebab-case slug from the prompt (at most 40 characters).
   Never ask for a ticket; a run without one is normal.
5. Type: decide it yourself from the prompt, without asking: fix = something that worked or should work is broken; feature = new or changed behaviour. Say the type and the reason in one line.
6. Title: one line from the prompt.
7. Write the prompt verbatim to a temporary file and run `node ${CLAUDE_PLUGIN_ROOT}/scripts/state.mjs init --id <id> --type <type> --title "<title>" [--ticket <ticket>] [--trivial] --prompt-file <tmp>`. Delete the temporary file. When an earlier run of the same ticket already has a module `decisions/<id>.md`, init gives this run the next free id (`EH-12-2`) and says so: from here on the run id is the one init printed.
8. With `--worktree`: `node ${CLAUDE_PLUGIN_ROOT}/scripts/state.mjs set artifacts.worktree_requested true`.
9. Read `${CLAUDE_PLUGIN_ROOT}/skills/run/ORCHESTRATOR.md` and follow it from the current phase. `PLUGIN` there means `${CLAUDE_PLUGIN_ROOT}`.
