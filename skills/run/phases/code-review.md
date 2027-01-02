# CODE_REVIEW

Goal: an independent judgment of the change against the design and the rules. Round `N` = `state.rounds.implement`.

## Brief for `eh:eh-code-reviewer`

- `base_commit` from state; the untracked files (`git ls-files -o --exclude-standard`, minus `.eh/`).
- Design path, `paths.checklist`, touched modules' `ARCHITECTURE.md`.
- `paths.gate(N)` and the output of `locks.mjs verify`.
- Round 2+ (delta review): the latest earlier code review `code-rM.md`, and two tree ids: `tree` from `gate-rM.json` (what that review saw) and from `paths.gate(N)` (now). If either is null, leave both out; the reviewer then reviews the whole change.
- Report path: `paths.codeReview(N)`.
- Never: the decisions file, implementer notes, the run's prompt.

Spawn it and wait. Then run `check-review.mjs <report>`.

## Next

- Any blocker or major: show them. `state.mjs transition IMPLEMENT --reason "review r<N>: <counts>"`. On `CAP:` follow the cap question in ORCHESTRATOR.md; "Accept as-is" (accept with known issues) logs `state.mjs override review-findings "<reason>"` and transitions DOCS_UPDATE.
- Only minors, or none: `state.mjs transition DOCS_UPDATE --reason "review approved r<N>"`. The minors are listed in `pr.md` at FINISH. Never run the project's build (`yarn build`, `npm run build`, ...): the harness has no build step; the gate's typecheck covers compile errors in the changed files, and the pull request's CI compiles the rest.
