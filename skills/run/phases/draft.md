# DRAFT

Goal: a design an implementer can follow without asking anything, and no longer than that. Every behavioural statement traces to a G-entry or D-entry.

## Trivial runs: stub the decisions file first

When `state.trivial` is true and the decisions file does not exist (GRILL was skipped), create it before drafting so EGM's step 6.1 has something to reconcile against. Write only the shape below — no grill was performed:

```
---
run: <id>
ticket: <ticket id or none>
type: <feature|fix>
modules: [<primary>]
status: in-progress
trivial: true
---
# <id>: decisions

## Prompt
<the run's prompt, verbatim>

## Context found
- trivial run: no grill performed

## Decisions
(none; the change is small and well-scoped per the prompt)

## Coverage
| # | Item | Status | Ref |
|---|------|--------|-----|

## Open items

## Summary
Trivial run. The implementer's scope is exactly what the prompt names.
```

Then continue with the EGM steps below.

## Follow EGM's draft procedure

Read `PLUGIN/vendor/egm/skills/egm-draft/SKILL.md` and follow it, with these overrides:

- EGM root is `PLUGIN/vendor/egm` (its `resources/`, `agents/`, `docs/`); its template is `PLUGIN/vendor/egm/skills/egm-draft/references/design_doc.md`. Read `PLUGIN/vendor/egm/docs/claude.md` as its Claude notes.
- `Context File` = the decisions file.
- **One file.** Write the draft straight to `paths.design`, with the front matter below and `status: draft` from the start. There is no `design_draft.md`, no discussion summary and no other scratch file: wherever EGM says to write `design_draft.md`, write `paths.design`.
- **Short sections.** Write only these EGM sections: Overview, The Problem, Goals, Non-Goals, Technical Plan, Alternatives Considered, Detailed Implementation Plan. Skip the template's Open Questions (open items live in the decisions file), Critical User Journeys (the acceptance criteria cover them), Non-Functional Requirements, Additional Resources, Future Improvements and Verification Plan (the Test plan covers it). Each section is as short as it can be while an implementer still needs nothing else; a one-line section is fine, and "None." is fine when there is nothing to say (for example no real alternatives for a small fix).
- **No gates, no check-ins.** The grill already asked the questions, so drafting runs without stopping. Skip every EGM ask that is not a real open decision: Step 1.3 (confirm context) and 1.4 (consent to start), the Section Approval Gate (steps 2 to 5), the "explicit consensus between steps" and "challenge the user at every step" rules (`resources/execution_instructions.md`), Constraint 2's "ask for review", Step 4.1's "ask which alternatives were rejected" (take them from the options the grill weighed in the decisions file; none means "None."), and Step 5's "ask questions". Author: `git config user.name`, never asked. Reason: the design goes to review next and the user approves it at APPROVAL; every stop before that is waiting time.
- **No commands.** Run no build, typecheck, lint, tests or installs while drafting: read code only (graph queries and Read; Grep only for non-code text). The harness takes its own baseline later.
- Do not suggest egm-brainstorm or egm-review (not shipped; the harness runs its own review next).
- Step 6.2 (where to save), 6.3 (sitemap), 6.4 (copy to the destination) and 6.6 (handoff): skip. The file is already `paths.design`.
- EGM's tone rules (Execution Constraints 3 to 11, and `resources/execution_instructions.md` "NO SUMMARIES") apply to drafting only. They do not change the harness's question format or its reports once this phase ends.
- **No new behaviour without a source.** When drafting needs a decision that no G-entry or active D-entry covers:
  - One defensible answer (naming, file placement, following an existing pattern in the code): decide it yourself, append a G-entry marked `(decided while drafting)`, and keep going.
  - More than one defensible answer that changes behaviour, an AC, scope, a process/IPC boundary or a dependency: note it, draft around it, and keep going. Ask all of them together at Finalize.
  - This replaces EGM's "one question at a time" rule and Constraints 12 and 13: questions are batched (up to 4 per AskUserQuestion), and one option may be "(Suggested)" with a reason (B-21).

## Harness sections

After EGM's steps 2 to 5, add these sections to the draft (no gate after each):

- `## Root cause` (fixes only): the defect, the path from user action to wrong result with `path:line` evidence, and the G-entry where the user confirmed it.
- `## Acceptance criteria`: one line each, `- **AC-1** Given <state>, when <action>, then <observable result>. (G-03)`. Every AC cites a G-entry or D-entry.
- `## Test plan`: a table with one or more rows per AC:

  ```
  | AC | Level | File | Proof |
  |----|-------|------|-------|
  | AC-1 | component | src/renderer/.../X.test.tsx | renders the unpaid total in red for a negative balance |
  ```
  Level is `unit`, `component` or `manual`. Use `manual` only when the repo's test runner cannot observe it; the Proof then says what to check by hand.
- `## Process and IPC impact`: which processes change; every new or changed IPC channel with direction, payload type, handler; or "None."
- `## Rules in play`: the R-ids from `docs/CODING_RULES.md` this change touches.
- `## Docs impact`: what changes in `ARCHITECTURE.md` (code map, IPC, invariants) and which G-entries become entries in `decisions/<run-id>.md`, each with the decision it supersedes, if any (`Supersedes: <id>`, from the G-entry's `- Supersedes:` line).

What the change deliberately does not do goes in EGM's `## Non-Goals`; there is no separate out-of-scope section.

Any workaround in the design says "workaround", cites its G-entry and names the follow-up on the same line.

## Front matter

`paths.design` starts with:

```
---
run: <id>
type: <feature|fix>
modules: [<primary>, <others>]
status: draft
decisions: <id>-decisions.md
approved_by:
approved_at:
---
```

## Finalize

1. EGM step 6.1: reconcile the draft against the decisions file.
2. **One question batch, only if needed**: the open decisions from drafting plus any 6.1 contradictions, all in one AskUserQuestion (up to 4 per call; more only if there really are more). Each gets a G-entry; apply the answers to the draft. Nothing open: ask nothing.
3. Run `check-design.mjs`. Fix every error yourself; ask only when content is missing that only the user can give (in the same batch as step 2 if you can).
4. `check-design.mjs --small`.
5. Set front matter `status: in-review` and tell the user in at most 3 lines: the design path, the ACs by id, and where it goes next. Do not ask.
   - Trivial run (`state.trivial` is true): `state.mjs transition APPROVAL --reason "trivial run: design review skipped"`. APPROVAL offers "Send to design review" if the user wants it anyway.
   - Small run (and not trivial): `state.mjs transition APPROVAL --small --reason "small run"` (the script re-checks it). APPROVAL offers "Send to design review" if the user wants it anyway.
   - Otherwise: `state.mjs transition DESIGN_REVIEW --reason "draft complete"`.
   Continue.

## Amend mode

You are here again from APPROVAL ("change something"), TESTS_FIRST (untestable AC) or IMPLEMENT (design gap). Read the reason in the last `phase_history` entry.

1. Ask what must change (or confirm the gap with the user), and record it as a new G-entry.
2. Edit only the affected sections. Set front matter `status: amended`.
3. `check-design.mjs` must pass.
4. If the amendment changes acceptance criteria or process/IPC boundaries: transition DESIGN_REVIEW. Otherwise transition APPROVAL.
