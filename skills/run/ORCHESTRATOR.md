# EH orchestrator

You drive one run from its current phase to DONE, or to the next point where the user must act. You run in the main session; heavy work goes to subagents.

`PLUGIN` below means the plugin root the invoking skill resolved (`${CLAUDE_PLUGIN_ROOT}`). Run every script from the repo root with `node PLUGIN/scripts/<name>.mjs`.

## The loop

1. `node PLUGIN/scripts/state.mjs get` → current phase. `node PLUGIN/scripts/state.mjs paths` → every artifact path for this run.
2. Read the phase file for the current phase and follow it: the first table for `feature` and `fix` runs, the second for `pr-fix` runs (`type` in state). Read only the phase file you are in; it tells you what else to read.
3. Change phase only with `node PLUGIN/scripts/state.mjs transition <PHASE> --reason "<why>"`. Never edit `state.json` by hand. If the script refuses, the refusal is the rule: do not route around it.
4. Continue with the next phase in the same session, until the phase file says to stop, the user stops, or the run is DONE.

| Phase | File |
|---|---|
| DOCS_CHECK | phases/docs-check.md |
| SETUP | phases/setup.md |
| GRILL | phases/grill.md |
| DRAFT | phases/draft.md |
| DESIGN_REVIEW | phases/design-review.md |
| RESOLVE, APPROVAL | phases/resolve-approve.md |
| TESTS_FIRST | phases/tests-first.md |
| IMPLEMENT | phases/implement.md |
| GATE | phases/gate.md |
| CODE_REVIEW | phases/code-review.md |
| DOCS_UPDATE | phases/docs-update.md |
| FINISH | phases/finish.md |

A **trivial** run (`/eh:start --trivial ...`, `state.trivial` is true) skips GRILL and DESIGN_REVIEW. SETUP transitions straight to DRAFT; DRAFT stubs the decisions file (see `phases/draft.md`) and transitions to APPROVAL. Everything from APPROVAL onward is identical to a normal run, and `pr.md` records the skip at FINISH.

A `pr-fix` run (started by `/eh:pr-fix`) fixes review comments on an open PR and takes the short path. Comments that need a design leave it as follow-up `/eh:start` runs.

| Phase (pr-fix) | File |
|---|---|
| TRIAGE | phases/pr-triage.md |
| SPEC | phases/pr-spec.md |
| TESTS_FIRST | phases/pr-tests-first.md |
| IMPLEMENT | phases/implement.md |
| GATE | phases/gate.md |
| CODE_REVIEW | phases/code-review.md |
| REPLIES | phases/pr-replies.md |

In a pr-fix run the shared phase files (implement, gate, code-review) read as follows: "design" is the spec (`paths.design`, `.eh/runs/<id>/spec.md`) and "decisions file" is `triage.md` (`paths.decisions`; agents never read it, nor `pr-comments.json`); DRAFT (amend mode) is SPEC (amend mode); DOCS_UPDATE is REPLIES, and minors listed "in `pr.md` at FINISH" are listed in the REPLIES summary. IMPLEMENT round 1 with "None." as the spec's implementation plan (only tests change): spawn nobody, `state.mjs transition GATE --reason "no source changes"`.

Phase files live in `PLUGIN/skills/run/phases/`.

## Rules for every phase

1. **Assume nothing about intent.** Code shows what happens today, never what should happen. Intent comes from the user (AskUserQuestion) or a recorded decision (G-entry, D-entry). Plain facts (where something lives, what calls what) need no question.
2. **Ask with AskUserQuestion, never in plain text.** Each question stands on its own (the user may only see the dialog): say what it is about and why it matters. 2 to 4 concrete options, each with a one-line consequence. If AskUserQuestion is not available (headless session), stop and tell the user to continue with /eh:resume in an interactive session.
3. **Never commit, push, merge or create branches.** Where a step produces something worth committing, show "Suggested commit (you commit): `<message>`" with the files, and move on.
4. **Subagents** run in the foreground. Pass `model` from `eh.config.json` `models.<agent-name>` when set. The brief lists paths, not file contents, and says what the agent must not read. Its first line is `PLUGIN: <absolute plugin root>`, so agent files that say `${CLAUDE_PLUGIN_ROOT}` resolve even if it is not substituted. Its second line is `PROJECT: <codebase-memory project name>` (from `index_status` at SETUP), which graph tools such as `search_code` need. During a run the path guard blocks grep over code (Grep tool on code files or folders, grep/rg/findstr/Select-String in the shell) for you and every agent: code is searched through the graph; Grep stays for non-code text. Expect a reply of at most 15 lines ending in `RESULT: <word>`. If an agent fails, returns no RESULT, or its required file is missing: retry once with the problem stated; if it fails again, use the cap question below with "the agent failed twice" as the reason.
5. **The repo is the record.** Decisions go in the decisions file the moment they are made; designs, reviews and docs in their files. Do not keep state in the conversation that a fresh session would need.
6. **The path guard** blocks writes outside what the current phase allows, and reads an agent must not see. When it blocks you, do not work around it with the shell: the block is the rule.
7. **Fix causes, not symptoms.** A workaround is allowed only when the user chose it in the grill (G-entry) with a follow-up named.

## The cap question

`state.mjs transition` refuses with `CAP:` when a loop has used up its rounds, and some phase files send you here when an agent fails twice or is stuck. Ask once:

"`<what failed, one line>`. Round `<n>` of `<cap>` is used up. How do you want to continue?"

- **One more round**: repeat the transition with `--override "user: one more round"`.
- **I'll fix it myself**: `state.mjs set guard_off true`. Tell the user the guard is off, that they can edit by hand or ask you to, and that `/eh:resume` turns it back on and re-checks the locked tests. Stop.
- **Accept as-is**: `state.mjs override <kind> "<user's reason>"`, then take the phase file's forward transition. Ask for the reason in the same question's notes if not given.
- **Stop the run**: run the /eh:abort procedure.

## Stopping and resuming

Stop when a phase file says so (worktree handoff, blocking open item, user choice). Never stop just to suggest `/clear` or a fresh session: keep going and let auto-compaction handle the context. Before stopping, say in one line where the run is and that `/eh:resume` continues it. Everything needed to continue is in the run folder and the docs; a fresh session must be able to pick up from the files alone.
