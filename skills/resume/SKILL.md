---
name: resume
description: Continue the active Electron Agent Harness run in this checkout from its saved state.
disable-model-invocation: true
---

# /eh:resume

1. Run `node ${CLAUDE_PLUGIN_ROOT}/scripts/status.mjs`. No active run: say so and stop.
2. If the path guard is off (`guard_off` is true; the user was fixing things by hand):
   1. Run `node ${CLAUDE_PLUGIN_ROOT}/scripts/locks.mjs verify` (skip if nothing is locked yet).
   2. For each changed, deleted or new test file it lists, show the diff (`git diff` for that file) and ask: Keep the change and re-lock it / I'll restore it myself (stop until they do).
   3. Re-lock the kept files: `node ${CLAUDE_PLUGIN_ROOT}/scripts/locks.mjs relock <file>...` (for new or deleted files use `locks.mjs lock`, which re-locks the full set).
   4. `node ${CLAUDE_PLUGIN_ROOT}/scripts/state.mjs set guard_off false`. Say the guard is back on.
3. Read `${CLAUDE_PLUGIN_ROOT}/skills/run/ORCHESTRATOR.md` and follow it from the current phase. `PLUGIN` there means `${CLAUDE_PLUGIN_ROOT}`. Phase files say how to continue a phase that was interrupted (for example the grill re-reads the decisions file and re-asks blocking open items).
