---
name: docs
description: Rebuild a module's ARCHITECTURE.md from the current code. Does not touch DECISIONS.md (decisions are only written by runs). Usage /eh:docs <module>
argument-hint: "<module>"
disable-model-invocation: true
---

# /eh:docs

Arguments: `$ARGUMENTS`

Rebuilds `docs/<module>/ARCHITECTURE.md` (or whatever `modules.<module>.docs` points to) for one module. Leaves `DECISIONS.md` alone. Intended for first-time setup of a module whose architecture doc never existed, and for the occasional refresh when the code has drifted from the doc.

Do not use this during an active run: `/eh:start` takes care of docs through DOCS_CHECK and DOCS_UPDATE. If a run is active in this checkout, this command stops with that message.

## Steps

1. Run `node ${CLAUDE_PLUGIN_ROOT}/scripts/check-config.mjs`. If it fails, show the errors and stop (fix with /eh:init).
2. Parse `$ARGUMENTS`: the single argument is the module name. Empty or more than one: ask for the module and stop. If the module is not in `eh.config.json`'s `modules`, list the configured modules and stop.
3. Check that no run is active in this checkout (`node ${CLAUDE_PLUGIN_ROOT}/scripts/status.mjs`). If one is active, stop and say which: `/eh:docs` only runs outside a run.
4. Make sure the code index is ready: `index_status` for this checkout; if not indexed, `index_repository` then poll `index_status` until ready.
5. Show the user the plan before writing anything: the module name, its source globs (from `eh.config.json`), the target `ARCHITECTURE.md` path, and whether that file exists today. Ask: Rebuild / Cancel.
6. On Rebuild, spawn `eh-docs-updater` with this brief:
   - First line: `PLUGIN: <absolute plugin root>` (the agent's references to `${CLAUDE_PLUGIN_ROOT}` resolve from this).
   - Second line: `PROJECT: <codebase-memory project name>` (from `index_status`).
   - Mode: `architecture-only`.
   - Module name, its `paths` globs, its docs folder path, and the ARCHITECTURE.md path.
   - The agent must not read, create or touch `DECISIONS.md`.
7. When the agent returns, run `node ${CLAUDE_PLUGIN_ROOT}/scripts/check-docs.mjs <module>`. Show the result. If it fails, split the errors by file:
   - Errors in `ARCHITECTURE.md`: read them to the user and ask whether to spawn the agent once more with those errors as feedback, or to stop.
   - Errors in `DECISIONS.md` or `decisions/` (a duplicate id, a bad `Supersedes`, a missing Decision or Why): the agent never touches those files, so don't send it back for them. List them and tell the user to fix them by hand; `/eh:docs` is done once `ARCHITECTURE.md` passes.
8. Show the final `ARCHITECTURE.md` path and remind the user to review and commit the change. This skill never commits.
