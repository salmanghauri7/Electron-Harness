# GRILL

Goal: a shared understanding of the change with zero assumptions, written down as the decisions file (`paths.decisions`). It is the only file you write in this phase.

## Read first

The run's prompt, the touched modules' `ARCHITECTURE.md`, `DECISIONS.md` and `decisions/`, `docs/CODING_RULES.md`, the titles of earlier designs in each module's `designs/` folder, and the grill checklist.

The checklist comes from `eh.config.json`'s `grill_checklist` field:
- **string** (preferred): a repo-relative path to the team's checklist file (default `docs/grill-checklist.md`, written by `/eh:init`). This file is the authoritative source — every built-in question is in it, visible and editable by the team.
- **array** (legacy): extra questions to append after the template at `PLUGIN/templates/grill-checklist.md`.

Each item is a `## N. Title` heading and keeps the number its heading shows (gaps are fine); its Coverage row uses that number. Array items are numbered after the template's last item. The decisions check and the GRILL -> DRAFT transition read the same list.

## Create or continue the decisions file

If it does not exist, create it:

```
---
run: <id>
ticket: <ticket id or none>
type: <feature|fix>
modules: [<primary>, <others>]
status: in-progress
---
# <id>: decisions

## Prompt
<the run's prompt, verbatim>

## Context found
- <file, symbol or doc read, and what it showed>

## Decisions

## Coverage
| # | Item | Status | Ref |
|---|------|--------|-----|

## Open items

## Summary
```

If it exists (resumed run), read it and continue from the questions still open. Re-ask any blocking open item first.

## 1. Explore silently

Use graph queries: the components, hooks, services, IPC handlers, callers and callees related to the prompt. For a fix, trace the failing path from the user's action to the wrong result. Text search is only for non-code text (strings, config keys, locale entries); note in "Context found" when you used it. Record what you read under "Context found".

## 2. Build the question tree

Sources: ambiguities in the prompt; the checklist; conflicts with active D-entries; current behaviour that the change depends on. Order it so parent decisions come before the ones that depend on them.

## 3. Ask in batches

- **Batch independent questions.** One AskUserQuestion call takes up to 4 questions: send together the questions whose answers don't depend on each other. A question that depends on another answer waits for the next batch. Each question has 2 to 4 concrete options, each with a one-line consequence in its description. One option may be labelled "(Suggested)" only with the reason stated in its description. "Other" is always available.
- **Settled checklist items in one go.** When the code (or the prompt) plainly settles a checklist item as not applicable, don't ask it on its own. Collect those items into one question: list each with its one-line evidence (`path:line` where it helps) and offer "All n/a as listed" / "Some need discussion (name them in the notes)". Items the user names go back into the tree. Their Coverage rows get `n/a` with the evidence as Ref.
- **Current behaviour is a question, not an answer.** When a decision depends on what the code does today, show `path:line` and the observed behaviour, and ask whether to keep it or change it.
- **Conflicts.** If an answer contradicts an active D-entry (D-NNN or <run-id>/D-n), ask explicitly: the new decision says `Supersedes: <id>`, or change the answer.
- **Fixes.** Present the root-cause hypothesis with code evidence and get it confirmed. Then list the other places with the same pattern (from the graph) and ask, for each, in scope or follow-up. A workaround is allowed only if the user chooses it here, and it must name a follow-up.

## 4. After each batch

1. Acknowledge the answers in 1 to 2 sentences.
2. Append one G-entry per answered question immediately (a crash must lose nothing):

```
### G-07 — <short title>
- Question: <the question as asked>
- Answer: <the user's answer, in their words where it matters>
- Why: <the reason given, or the consequence that decided it>
- Source: user | confirmed-code (path:line) | D-NNN | <run-id>/D-n
- Scope: durable | ticket-only
- Supersedes: <D-NNN or <run-id>/D-n>   (only when the answer replaces a recorded decision; leave the line out otherwise)
```

   `durable` = future work in this module must respect it (it becomes a D-entry in `decisions/<run-id>.md` at DOCS_UPDATE). `ticket-only` = only this change.
3. Re-plan the tree: an answer can add or remove branches.

## 5. Unknown answers

When the user doesn't know, add an open item and ask whether it blocks: `- O-1 (blocking): <question>` or `- O-1 (non-blocking): <question>`. A blocking item stops the grill: tell the user what must be found out, and stop. `/eh:resume` re-asks it.

## 6. Coverage

Every checklist item ends answered (Ref = G-id), `n/a` (Ref = the reason), or `open` (Ref = a non-blocking O-id). Fill the Coverage table, one row per numbered item.

## 7. Close

1. Write the Summary: what will change and what will not, in a few lines.
2. Show the summary and ask: Proceed to design / Add something / Revisit a decision.
3. On Proceed: `check-design.mjs --decisions --final` must print OK; fix what it reports (with the user when content is missing).
4. Suggested commit is not needed yet (the design approval bundles it).
5. `state.mjs transition DRAFT --reason "grill complete"` and continue.
