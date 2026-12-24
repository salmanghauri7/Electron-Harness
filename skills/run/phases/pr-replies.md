# REPLIES (pr-fix run)

Goal: every comment on the PR has a drafted answer, and the user knows exactly what to commit, push, post and run next. The harness posts nothing: the user posts the replies after pushing.

## 1. Draft `paths.replies` (= `.eh/runs/<id>/replies.md`)

```
# Replies: PR #<number>

## C-1 — fixed
<comment url>
Fixed: replaced the nested ternary with an early return (src/x.ts:42).

## C-3 — follow-up
<url>
Agreed, this needs a bigger change than a review fix; it's going into a separate change.

## C-4 — not-changed
<url>
<why, with the evidence from triage: the case is already guarded at src/z.ts:3>

## C-5 — answered
<url>
<the answer>
```

- Status: `fixed` (Action fix), `follow-up`, `not-changed` (skip), `answered` (reply). Comments with Action `none` (info) get no reply.
- Short, plain, peer to peer: what changed and where, or why not. No apologies, no praise, no promises about dates. Reasons for `not-changed` come from the T-entry, in the user's words where they gave some.
- A comment fixed by a change different from what the reviewer proposed says so and why.

`pr-fix.mjs check replies` must print OK.

## 2. Summary to the user

- Fixed: C-ids by kind, the gate result, the review verdict and rounds, known minors not fixed (from the last code review), overrides.
- Suggested commit (you commit): `fix: address review comments on #<number> (C-1, C-2, ...)` with the changed files (`git status --porcelain`). Test-only changes may go first as their own commit: `test: ... (C-4)`.
- Then: push, and post the replies from `replies.md` (each has its thread link). Post after pushing so "Fixed" is true when the reviewer reads it.
- Follow-up runs: each F-item from `triage.md` as a ready command, `/eh:start <prompt>`.

## 3. Close

`state.mjs transition DONE --reason "replies drafted"`. This clears the active run. `/eh:clean <id>` removes the run folder once the PR is merged.

Follow-ups and `git status --porcelain` is empty (nothing was fixed in this run, or it is already committed): ask "Start follow-up F-1 now?" Start now / Later. Start now: follow `PLUGIN/skills/start/SKILL.md` with that F-item's prompt (one run per checkout: further F-items wait for the next run). With uncommitted changes, say the follow-up can start once they are committed.
