# DESIGN_REVIEW

Goal: readers with no context expose the gaps the author can't see. You orchestrate; reviewers run as subagents. Round `N` = `state.rounds.design_review`.

## Brief (same for every reviewer)

- Target: `paths.design`, full file.
- Reading list: the files the design references, the touched modules' `ARCHITECTURE.md`, `DECISIONS.md` and `decisions/`, `docs/CODING_RULES.md`.
- Never: the decisions file, the run's prompt, this conversation. If the design only makes sense with something said in the grill, that is a finding.
- Round 2+: the settled findings from earlier rounds (rejected or overridden, with their reasons). Do not raise them again unless the design changed at that spot.
- Reply: only the findings, most severe first, at most 15, one table row each (Severity, Location, Reference, Finding, Required change). No preamble, no restating the design, no praise. Then the agent's own closing line if its instructions ask for one. Everything a reviewer replies lands in your context, so this cap matters.

## Reviewers (all in one message, in parallel, foreground)

EGM reviewers, each told to audit the target against its standard (its agent file already makes it read its persona first; no need to read EGM's review-loop skill for this):

| Agent | Standard |
|---|---|
| `eh:eh-impl-readiness` | `PLUGIN/vendor/egm/resources/document_standards/implementation-readiness-standard.md` |
| `eh:eh-codebase-details` | (none: checks claims against the code) |

Harness lenses: one `eh:eh-design-lens` agent, told to apply each of these lens files in turn:

| Lens file | When |
|---|---|
| `PLUGIN/skills/run/lenses/electron-boundaries.md` | always |
| `PLUGIN/skills/run/lenses/testability.md` | always |
| `PLUGIN/skills/run/lenses/consistency.md` | always |
| `PLUGIN/skills/run/lenses/root-cause.md` | fixes only |

A reviewer that fails or returns nothing is retried once; if it fails again, list it under "Not run" (never count it as zero findings).

## Merge into the report

Write `paths.designReview(N)`:

```
---
kind: design
round: <N>
verdict: findings
---
# Design review r<N>: <id>

| ID | Severity | Location | Reference | Finding | Required change | Resolution |
|----|----------|----------|-----------|---------|-----------------|------------|
| DF-1 | major | Test plan | AC-3 | ... | ... | |

## Not run
- <reviewer>: <why> (or "None.")
```

- Number findings DF-1, DF-2, ... continuing across rounds. Merge duplicates (same spot, same issue) into one row.
- Severity: EGM Blocker → blocker, Major → major, Nit → minor.
- Location: the design section name.
- Reference: the AC-n, R-NNN, D-NNN, <run-id>/D-n or G-NN it concerns; otherwise the standard or lens it breaks as `std:<standard-name>` or `lens:<lens-name>`. The checker drops a minor finding without a location or reference; a blocker or major without them is an error to fix in the report, never dropped.
- Leave Resolution empty.

Run `check-review.mjs <report>`. It prints counts; fix any structural errors it lists.

Then `state.mjs transition RESOLVE --reason "review round N"` and continue.
