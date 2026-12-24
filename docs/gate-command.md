# Repo gate command (`gate.command`)

Since plugin 0.2.0 the GATE phase can hand lint, typecheck and tests to your repository's own gate scripts: the same
scripts developers and CI run. Each check is then defined once, in the repository, instead of a second time inside
the harness.

Without `gate.command` nothing changes: the harness runs its own lint, typecheck and related tests against the run's
baseline, as before.

## Configuration

One command for all three checks:

```json
"gate": { "command": "npm run gate" }
```

One command per check. Each command replaces only the harness's own check of that name; a check you leave out stays
the harness's own:

```json
"gate": {
  "command": {
    "lint": "npm run gate:lint",
    "typecheck": "npm run gate:types",
    "unit": "npm run gate:test"
  }
}
```

| Rule | Why |
|---|---|
| Commands run as written, from the repository root, through the shell | The repo's gate script finds the changed files and its base itself |
| No `{files}` placeholder | Same reason; `/eh:doctor` and `check-config.mjs` reject it |
| No `--fix` | The gate never changes files |
| The keys of the object form are `lint`, `typecheck`, `unit` | They are the harness's check names, so `gate-r<N>.json` keeps the same check names |

**Which form to use:** the object form when your repo has one script per check. The three commands run at the same
time, as the harness's own checks do, and the result says which check failed. A single `npm run gate` that chains
them with `&&` stops at the first failing check, so the implementer sees one failure at a time. The string form suits
a repository whose gate really is one command.

**Exit codes.** 0 passes, 1 means "found new failures", anything else means "could not run" (for example 2, 127 for a
command that does not exist, 137 for a process killed for running out of memory). Every non-zero exit fails the gate:
a gate that could not run is never a pass.

## What the gate does with it

| Part | Without `gate.command` | With `gate.command` |
|---|---|---|
| Lock check (locked tests unchanged, none deleted) | `gate.mjs` | `gate.mjs`, unchanged |
| Lint, typecheck, tests | The harness's own checks against the run's baseline | The repo command for each check it names, judged by its exit code |
| Locked and changed test files | Part of the harness's unit check | Still run by the harness as the check `locked_tests` when the repo command runs the tests, after that command finishes. A test file that reports no test, and a new test that passes only on a re-run, still fail |
| Run baseline (`baseline.mjs`) | Lint, related tests, typecheck | Only the checks the harness still runs. The others are listed as `replaced_by_gate_command` in `baseline.json`; the SETUP typecheck is not started when the repo decides the typecheck |
| A passing result counts only for the code it checked | `gate.mjs` records the tree; `state.mjs` refuses a transition after a change | Unchanged |
| Overrides (`gate-fail`) | The user can accept a failed gate | Unchanged |

What is recorded, in `.eh/runs/<id>/gate-r<N>.json`:

```json
"checks": { "locks": "ok", "lint": "ok", "typecheck": "fail", "unit": "ok", "locked_tests": "ok" },
"gate_command": {
  "typecheck": { "command": "npm run gate:types", "exit": 1, "ms": 61234, "log": ".eh/runs/EH-1/gate-r2-typecheck.log" }
},
"new_failures": [{ "check": "typecheck", "fp": "npm run gate:types exited with 1 (found new failures); full output in .eh/runs/EH-1/gate-r2-typecheck.log\n<last 15 lines>" }]
```

The full output of each command is in the `.log` file next to it. `pr.md` lists each repo command with its exit code.

## Things to know before you switch it on

- **Base branch.** If your lint script compares against the merge base with a remote branch (for example
  `origin/main`), make it fetch that branch first. With an old remote ref, every file the branch changed since then
  counts as changed, and errors other people added there count as new: the gate then blames your change for files
  it never touched. Until the script fetches, run `git fetch` before a run.
- **Test time.** A repo script that runs the whole test suite runs it every GATE round. That is stricter than the
  harness's related tests, and slower. A related-tests variant of the script keeps the rounds short.
- **The scripts must exist on the branch.** `/eh:doctor` checks that each gate command resolves (for `npm run
  <script>` and `yarn <script>`, that `package.json` has the script). A branch cut before the scripts were merged fails
  that check.
- **Plugin version.** Set `min_harness_version` to `0.2.0` in the same commit as `gate.command`. Without it, a 0.1.0
  plugin rejects the `gate` key as unknown and stops; a later plugin that did not know a newer form of the key would
  warn and run its own gate instead.
- **Windows.** `cmd.exe` exits 1 for a command that does not exist; the harness recognises its English "is not
  recognized as an internal or external command" message and reports "could not run". On a non-English Windows a
  missing command shows as "found new failures" instead; the log file names the real cause. A process killed by a
  signal is reported as 137 on macOS and Linux only.
