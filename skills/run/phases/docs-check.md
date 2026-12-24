# DOCS_CHECK

Goal: the modules this run touches have valid docs before the grill reads them. No docs, no work; there is no bypass.

1. Read the run's prompt (`paths.prompt`). Use the code graph (`search_graph`, `trace_path`, `query_graph`) to find the code it is about. Map those files to modules with the `modules.<name>.paths` globs in `eh.config.json`.
2. Show the candidate modules with the evidence (file paths and why they match). Ask the user to confirm: which modules this touches, which one is primary, and whether any is new (does not exist yet).
   - New module: ask for its name and source globs, add it to `eh.config.json` `modules` with `docs: docs/<name>`, and run `check-config.mjs`. New modules are exempt from this check; their docs are created at DOCS_UPDATE from the design.
3. Record the answer: `state.mjs set modules '{"primary":"<m>","others":[...],"new":[...]}'`.
4. Run `check-docs.mjs <module>...` for every touched module that is not new.
5. All pass → `state.mjs transition SETUP --reason "docs valid"` and continue.
6. Any fail → show exactly what is missing per module.
   When a module's only errors are line references in its `ARCHITECTURE.md` (typical right after upgrading to 0.10.0), this is not the baseline path: replace each by the file and name it points at (read the code through the graph; module docs are writable in this phase), show the change, ask Approve / Edit, and re-run `check-docs.mjs`.
   When a module's errors are in `DECISIONS.md` or in a file under `decisions/` (for example a duplicate id from a merge), no run may edit those files and the guard blocks it: show the errors and say the user fixes them outside the run, in its own commit, then `/eh:resume`. Never take the baseline path for them.
   For any other failure (`ARCHITECTURE.md` missing or incomplete), ask:
   - **Draft them now**: spawn `eh:eh-docs-updater` in baseline mode, one module per agent (brief: "baseline", module name, source globs, docs folder). Baseline writes `ARCHITECTURE.md` only; it creates no `DECISIONS.md`. Then show each drafted file to the user section by section and ask Approve / Edit for each file. Apply edits. Run `check-docs.mjs` until it passes. Suggested commit: `docs(<module>): baseline docs`.
   - **I'll write them**: say which headings are needed in `ARCHITECTURE.md` (`PLUGIN/templates/ARCHITECTURE.md`; no `DECISIONS.md` is needed), stop. `/eh:resume` re-runs this check.
   - **Abort**: run the /eh:abort procedure.
7. When every touched module passes: transition to SETUP.
