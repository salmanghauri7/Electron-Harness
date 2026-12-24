# {{app_name}}

{{one_line_description}}

## Processes

- main: {{main_globs}}
- preload: {{preload_globs}}
- renderer: {{renderer_globs}}

## Commands

{{commands_list}}

## Non-negotiables

1. No production data, ever: dev runs, tests and fixtures use mock or non-production data only.
2. Docs are the truth: read `docs/<module>/ARCHITECTURE.md`, `DECISIONS.md` and `decisions/` before changing a module. When behaviour changes, update `ARCHITECTURE.md` and record new decisions in a new file under `decisions/`.
3. Never weaken a test to make it pass. A wrong test is raised with the user.
4. The renderer has no Node or Electron access; it uses the API preload exposes.
5. Run the gate (lint, typecheck, affected tests) before claiming done.

## Where docs live

- `docs/CODING_RULES.md`: cross-module rules (R-ids).
- `docs/<module>/ARCHITECTURE.md`, `DECISIONS.md`, `decisions/`, `designs/`: per module. Modules are listed in `eh.config.json`.
- `ARCHITECTURE.md` points at code by file and name (function, component, hook, constant, IPC channel), never by line number.
- `DECISIONS.md` holds the older decisions (D-001 and up) and is frozen. New decisions go in `decisions/<run-id>.md`, one file per run, ids `<run-id>/D-1`, `<run-id>/D-2`, and so on. A decision that replaces an old one says `Supersedes: <id>` in the new file; the old entry is not edited.

## Harness

`/eh:start <prompt>` begins a run, `/eh:resume` continues it, `/eh:status` shows it, `/eh:abort` ends it, `/eh:doctor` checks the setup.

{{project_notes}}
