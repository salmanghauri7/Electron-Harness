# SPEC (pr-fix run)

Goal: one short file an implementer, a test writer and a reviewer can work from without seeing the PR thread or the triage. It plays the role of the design: `paths.design` (= `.eh/runs/<id>/spec.md`). Agents never read `triage.md` or the raw comments, so the spec quotes every comment it fixes.

## Write the spec (first time)

From the `fix` rows of `triage.md`:

```
---
run: <id>
type: pr-fix
pr: <number>
modules: [<primary>, <others>]
status: ready
---
# PR #<number>: review fixes

## Comments
### C-1 — minor — src/x.ts:42
> <the reviewer's comment, verbatim; trim only quoted code blocks>
Change: <what changes, one or two lines; name the rule (R-NNN) when there is one>

### C-2 — bug — src/y.ts:10
> <comment>
Change: <the fix>. Cause: <what is wrong, with path:line>

## Acceptance criteria
- **AC-1** Given <state>, when <action>, then <observable result>. (C-2)

## Test plan
| AC | Level | File | Proof | Expect |
|----|-------|------|-------|--------|
| AC-1 | unit | src/y.test.ts | total is 0 for an empty list | red |

## Test changes
- C-4: `src/z.test.ts`: <change to existing tests, for a test comment that adds no AC>
(or "None.")

## Detailed Implementation Plan
- `src/x.ts`: C-1 <what to change>
- `src/y.ts`: C-2 <what to change>
(or "None." when only tests change)

## Non-Goals
- C-3: not here (follow-up run F-1). C-5: reply only. Code these comments point at stays as it is.

## Rules in play
R-031
```

- Every bug comment gets an AC whose test is `red` before the fix. A test comment gets an AC whose test is `green` on today's code (it adds coverage), or a line under Test changes. Minor comments need no AC.
- Every minor and bug comment is named in the implementation plan with its file in backticks. Name only files the comment needs; anything else the code turns out to need comes back as a design gap.
- Each `Change:` line carries out the comment's agreed Plan in `triage.md` (its Agreed T-entry), and nothing else. Detail it, never change it: a different approach, another file the plan didn't name, or a bigger change goes back to the dev first (a new T-entry, the row's Plan and Agreed updated).
- An expected behaviour the comment, the code and the T-entries don't settle is a question for the user (record a T-entry in `triage.md`), never a guess.

Run `pr-fix.mjs check spec`. Fix every error. It prints `tests` (any test work) and `source` (the plan names files).

## Baseline and next

1. No `baseline.json` yet: `baseline.mjs` (lint and related tests of the plan files, plus the typecheck started at TRIAGE). Show its one-line summary. If it refuses because code already changed, show the files and ask the user how to proceed.
2. Tell the user in at most 4 lines: the comments being fixed (C-ids by kind), the ACs, and where it goes next. Do not ask.
3. `tests` true: `state.mjs transition TESTS_FIRST --reason "spec ready"`. Otherwise: `locks.mjs lock --no-tests` (locks existing mocks and fixtures), then `state.mjs transition IMPLEMENT --reason "spec ready, no test work"`. Continue.

## Amend mode

You are back from TESTS_FIRST (a test expected green came out red, or an AC is untestable) or IMPLEMENT (design gap). Read the reason in the last `phase_history` entry.

1. The dev agreed to a plan per comment, so any change to how a comment is handled needs their consent again: show the comment, the agreed plan, what turned out different, and the new plan. Record the answer as a T-entry in `triage.md` and update that row's Plan and Agreed. When the gap shows a comment needs a design after all, the options are: Move it to a follow-up run (its triage row becomes `rework` / `follow-up` with an F-item, and it leaves the spec) / Widen this fix (name the files).
2. Edit only what changed. Set `status: amended`. `pr-fix.mjs check triage` and `pr-fix.mjs check spec` must print OK.
3. ACs or test changes added or changed: `state.mjs transition TESTS_FIRST`. Otherwise: `state.mjs transition IMPLEMENT`.
