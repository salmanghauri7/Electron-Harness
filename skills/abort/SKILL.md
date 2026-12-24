---
name: abort
description: End the active Electron Agent Harness run without finishing it. --cleanup also removes its worktree.
argument-hint: "[--cleanup]"
disable-model-invocation: true
---

# /eh:abort

1. Run `node ${CLAUDE_PLUGIN_ROOT}/scripts/status.mjs`. No active run: say so and stop.
2. Ask: "Abort run `<id>` (phase `<phase>`)? Its files stay: decisions, design, reviews, tests and code changes are not touched." Abort / Keep the run.
3. On Abort: `node ${CLAUDE_PLUGIN_ROOT}/scripts/state.mjs transition ABORTED --reason "<user's reason>"`.
4. With `--cleanup` and a worktree (`state.mjs get worktree`):
   - If this session runs inside that worktree, say it must be removed from the original checkout with `/eh:clean <id>`, and stop.
   - Otherwise ask for confirmation, then `node ${CLAUDE_PLUGIN_ROOT}/scripts/worktree.mjs remove <id>`. If git refuses because of uncommitted changes, show that and ask before retrying with `--force`.
5. Never delete branches, reset, or revert files. Say what remains (branch, uncommitted changes) and that the user decides what to keep.
