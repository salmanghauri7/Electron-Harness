# TRIAGE (pr-fix run)

Goal: every review comment on the PR is checked against the code, gets a kind, an action and a plan, and the dev agrees to the plan for each one before anything changes. Output: `paths.decisions` (= `.eh/runs/<id>/triage.md`), the only file you write in this phase.

## 0. Worktree (only when `state.artifacts.worktree_requested` is true and `state.worktree` is null)

Run `worktree.mjs create --branch <state.pr.head>`. If install fails, show the output and ask: Retry / Continue without a worktree (only if this checkout is on the PR branch with a clean tree) / Stop. On success tell the user to open Claude Code in the printed folder and run `/eh:resume`, and why (this session's hooks, project folder and code index still point here). Stop.

## 1. Setup (first time in this phase)

1. `baseline.mjs typecheck --detach`: the typecheck of the untouched code runs in the background while you triage. Don't wait for it.
2. Code index for this folder. Note the project name from `index_status` for the `PROJECT:` line of every brief.
   - Not indexed: `index_repository` (`mode: full`), poll until ready, `index-check.mjs record`.
   - Indexed: `index-check.mjs diff`. `stored` null or `changed` empty → `index-check.mjs record`. `changed` null (stored unreachable) → treat as stale. Otherwise `check_index_coverage` with `paths: <changed>`: all fresh → record; any stale (or stale assumed) → `index_repository` (`mode: "fast", async: true`), don't poll (graph queries return nothing until it catches up), don't record. `record` means "the index is built at HEAD", which is not true yet; if the job fails or is cancelled, a recorded HEAD would hide the changed files from every later run. Section 6 checks the job once and records only if it succeeded.
3. Read: `paths.prompt` (the comments, numbered C-1..C-n), `paths.comments` (`pr-comments.json`: thread ids, URLs, outdated flags), `docs/CODING_RULES.md`.
4. Modules: map the commented file paths to modules with the `modules.<name>.paths` globs in `eh.config.json` (a fact, no question). `state.mjs set modules '{"primary":"<module with most comments>","others":[...],"new":[]}'`. No file in any module: leave `primary` null. Read the `ARCHITECTURE.md`, `DECISIONS.md` and `decisions/` of those modules where they exist.

Resumed run with `triage.md` present: read it and continue from the comments that have no row, no plan, or an empty Agreed.

## 2. Verify each comment

For each comment read the code it points at (graph tools; for an outdated comment find where that code is now) and the thread's replies. Decide on evidence, never on the reviewer's authority alone:

**Kind** (when torn between two, take the heavier one):

| Kind | It is | Path |
|---|---|---|
| `minor` | style, naming, lint, readability, a small refactor; no behaviour change | implement, gate, review |
| `bug` | observable behaviour is wrong, and a test can show it | red test first, then implement, gate, review |
| `test` | asks only for test changes: missing coverage, a weak or wrong assertion, test structure | test writer, gate, review |
| `rework` | needs a design: new or changed behaviour beyond fixing a defect, a different approach, a process/IPC boundary change, more than one module, more than about 3 source files, or the reviewer and author must first agree on intent | its own full `/eh:start` run, after this one |
| `question` | the reviewer asks, and no change is requested | reply only |
| `info` | approval, praise, an FYI: nothing asked | nothing (Action `none`, no reply) |

**Verdict**:
- `valid`: the code shows the reviewer is right.
- `wrong`: you have evidence the premise is false: the case is already handled (`path:line`), the suggestion would break an R-rule or an active D-entry, or it reintroduces a bug.
- `unclear`: you can't tell what is asked, or which of two readings is meant.

**Fold** a light comment into a rework comment when the rework will replace the code it points at: give it Action `follow-up` and name it in the same F-item.

## 3. Plan each comment

For every comment write a one-line **Plan**: what will happen to it and how. A fix names the approach and the file (`src/x.ts: replace the nested ternary with an early return`); a bug names the cause and the fix; a follow-up names the F-item; a reply says what the answer will say; info says "nothing to do". Write the rows into `triage.md` now (`status: in-progress`, Agreed empty), so a crash loses nothing.

## 4. Consent: one question per comment

The dev agrees to how every comment is handled before anything changes. Go through the comments in order, up to 4 per AskUserQuestion call (Rule 2 of ORCHESTRATOR.md), one question per comment. Each question stands on its own: the C-id, kind and location, the comment quoted (short), the code at `path:line` when it helps, and your Plan. Options by case:

| Case | Options |
|---|---|
| `valid`, clear (minor, bug, test) | Fix as planned (Suggested) / Fix it differently (say how in the notes) / Don't change it, reply instead / Move to a follow-up run |
| `wrong` | Why it looks wrong, with evidence. Don't change it, reply with the evidence (Suggested) / Fix it anyway / Ask the reviewer back |
| `unclear` | Your best readings, each with its plan, as the options |
| bug whose expected behaviour neither the comment nor the code settles | The candidate behaviours, each with its plan |
| rework | Follow-up run F-n as planned (Suggested) / Fix it here as a light change (say how) / Don't change it, reply |
| against an active D-entry or a G-entry of the original design | Supersede it (rework follow-up, since a recorded decision changes) / Keep it, reply with the decision |
| question | The answer you'll draft (factual ones from the code). Reply like this (Suggested) / Reply differently (say what) |
| info | Nothing to do (Suggested) / Reply anyway |

"(Suggested)" only on the option you'd pick, with the reason in its description.

After each batch, at once:
1. One T-entry per comment under `## Decisions`: Question = the comment and the plan as shown, Answer = the chosen option and any notes in the dev's words, `Source: user`.
2. Update the row to match the answer (Kind, Verdict, Action, Plan; a new F-item if it moved to a follow-up) and put the T-id in **Agreed**.
3. An answer that changes the plan into something new (a different approach, a bigger change): show the new plan in the next batch and ask again; Agreed gets the T-id of that answer.

## 5. Write `triage.md`

```
---
run: <id>
pr: <number>
status: in-progress
---
# PR #<number> triage

## Comments
| C | Location | Kind | Verdict | Action | Plan | Note | Agreed |
|---|----------|------|---------|--------|------|------|--------|
| C-1 | src/x.ts:42 | minor | valid | fix | src/x.ts: early return instead of the nested ternary | R-031 | T-1 |
| C-2 | src/y.ts:10 | bug | valid | fix | red test for an empty list, then initial value 0 in reduce | cause src/y.ts:14 | T-2 |
| C-3 | review | rework | valid | follow-up | follow-up run F-1 | | T-3 |
| C-4 | src/z.ts:5 | minor | wrong | skip | no change; reply: already guarded at src/z.ts:3 | src/z.ts:3 | T-4 |
| C-5 | conversation | question | valid | reply | answer: counts are cached per note (src/y.ts:30) | | T-5 |
| C-6 | review | info | valid | none | nothing to do (approval) | | T-6 |

## Decisions
### T-1 — C-1: fix as planned?
- Question: <the comment and the plan, as asked>
- Answer: Fix as planned
- Source: user

## Follow-up runs
- F-1 (C-3): <prompt for /eh:start: what to change and why, the comment quoted, "from review of PR #<number>"; no ticket id, so the run gets its own id>
```

Rules the checker enforces: one row per comment, each with a Plan; `fix` only for minor, bug and test; `rework` → `follow-up` (or `skip` by the user's decision); `question` → `reply`; `info` ↔ `none`; `skip` and verdict `wrong` need the user's T-id; every `follow-up` comment is named in an F-item; at `status: complete`, every row's Agreed is a T-entry with `Source: user` and no comment is `unclear`. Group related rework comments into one F-item; unrelated ones get their own.

Set `status: complete` when every comment is agreed, then `pr-fix.mjs check triage` must print OK. Fix what it reports.

## 6. Next

Show the agreed triage in one line per comment (C-id, kind, action, plan in a few words) and the follow-up runs. No further question: the dev agreed to each one.

Code index: `index-check.mjs diff`: when `stored` differs from `head`, section 1 started a background re-index and left the commit unrecorded. Check that job once with `index_repository` (`status: true`, same `repo_path`), no polling: only `succeeded` → `index-check.mjs record`. Any other answer leaves it unrecorded: `queued`, `running`, `failed`, `cancelled`, an error, and `idle` (no job has run in this session, the usual answer when the run resumed in a new session, so nothing shows the re-index finished). The next run diffs from the old commit and checks those files again.

- The summary's `fix` counts are not all zero: `state.mjs transition SPEC --reason "triage: <n> to fix, all agreed"` and continue.
- Nothing to fix here: `state.mjs transition REPLIES --reason "triage: nothing to fix in this run"` and continue.
