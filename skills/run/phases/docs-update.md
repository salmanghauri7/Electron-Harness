# DOCS_UPDATE

Goal: the module docs hold this run's durable knowledge, so the next grill reads the truth. A run is not done until this passes; there is no skip.

1. Spawn `eh:eh-docs-updater` in update mode. Brief: "update", the run id (its decisions go in `decisions/<run-id>.md` of each module), the decisions file, the design, `base_commit` and the untracked files, the touched modules (primary, others, new) with their docs folders.
2. Run `check-docs.mjs <module>...` for every touched module, new ones included.
3. Keep for the FINISH summary (no question here): `git diff --stat` for the docs folders, the decisions written in `decisions/<run-id>.md` (id and title) and what they supersede, and the ARCHITECTURE sections changed.
4. Suggested commit (you commit): `docs(<module>): decisions and architecture for <id>`.
5. `state.mjs transition FINISH --reason "docs updated"` and continue.
