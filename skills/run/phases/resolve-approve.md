# RESOLVE and APPROVAL

## RESOLVE

Goal: every finding in the latest design review ends accepted, rejected or overridden, and the user is asked only where their judgment is needed.

1. **Sort every finding** (blockers, then majors, then minors) into one of three piles:
   - **Clear fix**: the finding is valid and its fix changes no behaviour, AC, scope or decision (missing detail, wrong path, unclear wording, a test-plan gap the ACs already imply). Edit the design and write `accepted`. Don't ask.
   - **Needs a decision**: the fix would change behaviour, an AC, scope or a process/IPC boundary, or it contradicts a G-entry or D-entry.
   - **You think it is wrong**: you have evidence the finding is mistaken.
2. **Ask about the last two piles only**, batched (up to 4 findings per AskUserQuestion). Each question says what the reviewer saw and your assessment (a proposed fix, or why you contest it), with options such as Fix as proposed / Keep the design as is / Other. Write the outcome into the report's Resolution column (`accepted`, `rejected: <reason>` or `overridden: <reason> (G-NN)`), and append a G-entry for every decision.
3. **Overrides** (the user keeps the design despite a valid finding) are logged twice: a G-entry whose Question names the finding id (for example "Keep AC-3 as is despite DF-4?"), and `overridden: <reason> (G-NN)` in the Resolution column.
4. The clear fixes you accepted without asking are not confirmed here: APPROVAL lists them, and "Change something" there undoes any of them.
5. When done, `check-review.mjs <report>` must show `unresolved: 0`, and `check-design.mjs` must print OK.

**Another round?** If any blocker or major was `accepted` (the design changed materially): `state.mjs transition DESIGN_REVIEW --reason "material changes"`. The default cap is one round, so this usually returns `CAP:`: follow the cap question in ORCHESTRATOR.md ("One more round" reviews again; "Accept as-is" continues to APPROVAL).

Otherwise: `state.mjs transition APPROVAL --reason "findings resolved"`.

## APPROVAL

Ask: "Approve the design for `<id>` for implementation?" with a short summary: 3 lines on the design and the review outcome (rounds, findings accepted, overrides; or "no design review: small run"), then the clear fixes RESOLVE accepted without asking (id and one line each), and any G-entries marked `(decided while drafting)`. This is the one place the user sees all of that, so list them all.

- **Approve**:
  1. Set front matter `status: approved`, `approved_by: <git config user.name>`, `approved_at: <ISO time>`. Run `check-design.mjs`.
  2. `check-review.mjs --bundle`: joins the design-review rounds into the one committed `<id>-reviews.md` next to the design.
  3. Suggested commit (you commit): `docs(<module>): design <id>` with the decisions file, the design and `<id>-reviews.md`.
  4. `state.mjs transition TESTS_FIRST --reason "approved"`.
  5. Keep going: continue with TESTS_FIRST in this session (do not stop, do not suggest `/clear`; the user can't be asked to run it and you can't run it). From here work only from the files: the design, the decisions file and the run folder, not from what was said in the grill. If the context fills up, Claude Code compacts it on its own and the SessionStart hook tells you to re-read ORCHESTRATOR.md and the phase file.
- **Send to design review** (only offered when design review was skipped as a small run): `state.mjs transition DESIGN_REVIEW --reason "user asked for review"`.
- **Change something** (including undoing an auto-accepted fix): `state.mjs transition DRAFT --reason "change requested: <what>"` (amend mode).
- **Abort**: run the /eh:abort procedure.
