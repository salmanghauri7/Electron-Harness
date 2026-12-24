---
name: clean
description: After a run is merged or aborted, remove its worktree, its code index and its run data.
argument-hint: "<run-id>"
disable-model-invocation: true
---

# /eh:clean

Run id: `$ARGUMENTS` (required; ask for it if empty).

1. Find the run's state: `.eh/runs/<id>/state.json` here, or in its worktree (`worktree_dir` from `eh.config.json`). Not found: say so and stop.
2. The run must be DONE or ABORTED. Otherwise say so and stop (/eh:abort first).
3. Show what will be removed: the worktree folder (if any), its code index, and `.eh/runs/<id>/` (state, baseline, gate results, red evidence, notes, per-round review reports, pr.md). Say what stays: the committed decisions, design and `<id>-reviews.md` in `docs/`, and every branch. Ask: Clean / Keep.
4. On Clean:
   - Worktree: `node ${CLAUDE_PLUGIN_ROOT}/scripts/worktree.mjs remove <id>`. If git refuses (uncommitted changes), show it and ask before `--force`.
   - Run data: delete `.eh/runs/<id>/` (in this checkout; the worktree's copy went with the worktree).
5. Report what was removed. Never delete branches.
