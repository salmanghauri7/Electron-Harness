---
name: pr-fix
description: Fix the review comments on an open PR. Triages every unresolved comment (minor, bug, test, rework, question, info), verifies it against the code, asks the dev to agree to the plan for each one, fixes the light ones through tests/implement/gate/review, drafts a reply per comment, and turns rework comments into follow-up /eh:start runs. Usage /eh:pr-fix [--worktree] [--all] <PR number>
argument-hint: "[--worktree] [--all] <PR number>"
disable-model-invocation: true
---

# /eh:pr-fix

Arguments: `$ARGUMENTS`

1. Run `node ${CLAUDE_PLUGIN_ROOT}/scripts/check-config.mjs`. If it fails, show the errors and stop (fix with /eh:init).
2. Parse the arguments: `--worktree`, `--all`, and the PR number (a bare number, or the number at the end of a PR URL). No number: ask for it and stop.
3. Run `node ${CLAUDE_PLUGIN_ROOT}/scripts/pr-fix.mjs start <number> [--worktree] [--all]`. It routes through the configured `pr_provider` in `eh.config.json` (currently `github` via the `gh` CLI; `gitlab` adapter is a stub). The provider needs to be installed and logged in. It checks, and refuses with the fix when one fails:
   - no other run is active in this checkout;
   - the PR is open and its pushed head is in this checkout's history (you're on the PR branch and up to date), or with `--worktree`, a local branch of that name is;
   - the working tree is clean (without `--worktree`).
   Then it fetches the unresolved review threads, plus review summaries and conversation comments newer than the PR's last commit (`--all`: every one), and starts run `pr-<number>` at TRIAGE.
   - Refused: show the reason and stop. Never switch branches, pull, stash or commit for the user.
   - "No unresolved review comments": say so (mention `--all` if it left older ones out) and stop.
4. Read `${CLAUDE_PLUGIN_ROOT}/skills/run/ORCHESTRATOR.md` and follow it from the current phase (a pr-fix run: second phase table). `PLUGIN` there means `${CLAUDE_PLUGIN_ROOT}`.
