# Coding rules

Cross-module rules, one entry per rule. The code reviewer checks every rule here. Rules marked `Enforced by: eslint:<rule>` must also be on in ESLint (`/eh:doctor` checks it); their lint message names the R-id. In a repo without ESLint every rule is `Enforced by: review`.

Entry format:

```
## R-NNN — <title>
- Applies to: main, preload, renderer   (process names from eh.config.json, or "all")
- Rule: what must or must not happen
- Why: the risk it prevents
- Level: advisory                        (optional; leave it out for blocking rules)
- Enforced by: eslint:<rule-name> | eslint:<rule-name> + review | review
- Example: a short do/don't
```

`eslint:<rule> + review` means lint catches part of the rule and the reviewer checks the rest. Breaking a blocking rule is a major finding (it blocks approval); breaking an advisory rule is minor. The gate still fails on any new lint error, advisory or not.

Growth rule: every bug that escapes to production becomes a rule here (or in ESLint if it is mechanical).

## R-001 — No Node or Electron APIs in the renderer
- Applies to: renderer
- Rule: renderer code imports neither `electron` nor Node built-ins (`fs`, `path`, `node:*`, ...).
- Why: a compromised page with Node access owns the user's machine.
- Enforced by: eslint:no-restricted-imports
- Example: call `window.api.readSettings()` exposed by preload, not `fs.readFileSync`.

## R-002 — nodeIntegration stays off
- Applies to: main
- Rule: never set `nodeIntegration: true` in webPreferences.
- Why: gives web content full Node access.
- Enforced by: eslint:no-restricted-syntax
- Example: leave it unset (default false).

## R-003 — contextIsolation stays on
- Applies to: main
- Rule: never set `contextIsolation: false`.
- Why: without it, page scripts can reach preload internals.
- Enforced by: eslint:no-restricted-syntax
- Example: leave it unset (default true).

## R-004 — Renderers stay sandboxed
- Applies to: main
- Rule: never set `sandbox: false`.
- Why: the sandbox limits what a compromised renderer can do.
- Enforced by: eslint:no-restricted-syntax
- Example: leave it unset (default true).

## R-005 — webSecurity stays on
- Applies to: main
- Rule: never set `webSecurity: false`.
- Why: disables same-origin protection.
- Enforced by: eslint:no-restricted-syntax
- Example: fix the origin or CSP instead.

## R-006 — No synchronous IPC
- Applies to: preload, renderer
- Rule: never call `ipcRenderer.sendSync`.
- Why: it freezes the renderer until main answers.
- Enforced by: eslint:no-restricted-syntax
- Example: `ipcRenderer.invoke('settings:get')` with `ipcMain.handle` in main.

## R-007 — No remote module
- Applies to: main, preload, renderer
- Rule: never use `@electron/remote` or `enableRemoteModule: true`.
- Why: deprecated and gives the renderer main-process objects.
- Enforced by: eslint:no-restricted-imports
- Example: expose a narrow preload API instead.

## R-010 — Preload exposes a minimal API
- Applies to: preload
- Rule: expose named functions through `contextBridge.exposeInMainWorld`; never expose `ipcRenderer` itself or a generic send/invoke for any channel.
- Why: a raw IPC handle lets any page script call every main handler.
- Enforced by: review
- Example: `getNote: (id) => ipcRenderer.invoke('note:get', id)`.

## R-011 — IPC channels are declared in one place
- Applies to: main, preload, renderer
- Rule: channel names and payload types live in one shared module; no string literals for channels elsewhere.
- Why: drift between sender and handler fails silently.
- Enforced by: review
- Example: `ipcMain.handle(CHANNELS.noteGet, ...)`.

## R-012 — Main validates IPC input
- Applies to: main
- Rule: every `ipcMain.handle` / `on` handler validates its arguments before use.
- Why: the renderer is untrusted.
- Enforced by: review
- Example: check types and ranges, reject unknown fields.

## R-013 — openExternal gets validated URLs only
- Applies to: main, preload
- Rule: `shell.openExternal` only receives URLs checked against an allowlist of schemes/hosts.
- Why: arbitrary URLs can launch local programs.
- Enforced by: review
- Example: allow `https:` and `mailto:` only.

## R-014 — Navigation and new windows are restricted
- Applies to: main
- Rule: handle `will-navigate` and `setWindowOpenHandler`; deny anything not explicitly allowed.
- Why: stops a page from navigating the app to hostile content.
- Enforced by: review
- Example: `setWindowOpenHandler(() => ({ action: 'deny' }))` plus allowlisted `openExternal`.

## R-015 — No heavy synchronous work on the main thread
- Applies to: main
- Rule: no sync file/crypto/CPU-heavy work in main-process handlers.
- Why: main freezes every window while it works.
- Enforced by: review
- Example: `fs.promises`, worker threads.

## R-016 — No secrets in the renderer
- Applies to: renderer
- Rule: API keys, tokens and credentials never reach renderer code or bundles.
- Why: renderer code is readable by anyone with the app.
- Enforced by: review
- Example: main holds the token and makes the call.

## R-017 — A Content Security Policy is set
- Applies to: main, renderer
- Rule: every window loads with a CSP (header or meta tag) that disallows inline script.
- Why: limits damage from injected content.
- Enforced by: review
- Example: `default-src 'self'; script-src 'self'`.

## R-020 — Reuse before creating
- Applies to: all
- Rule: before adding a helper, component or hook, search the code graph for an existing one and reuse it.
- Why: duplicates drift apart and double the fixes.
- Enforced by: review
- Example: use the existing date formatter instead of a new one.

## R-021 — No new dependency without design approval
- Applies to: all
- Rule: a package may be added only if the approved design lists it.
- Why: every dependency is supply-chain and upgrade cost.
- Enforced by: review
- Example: the design's implementation plan names the package and why.

## R-022 — No dead code
- Applies to: all
- Rule: no unused components, exports or styles, no unreachable branches, no commented-out code.
- Why: it misleads the next reader.
- Enforced by: review
- Example: delete it; git keeps history.

## R-023 — No TODO without a ticket
- Applies to: all
- Rule: every TODO names a ticket ID.
- Why: an untracked TODO is never done.
- Enforced by: review
- Example: `// TODO(EH-123): ...`.

## R-024 — Every state the design lists is handled
- Applies to: all
- Rule: empty, loading, error and other states named in the design each have code and a test.
- Why: unhandled states are where users get stuck.
- Enforced by: review
- Example: the list shows an empty message and a retry on error.

## R-025 — No magic strings
- Applies to: all
- Rule: a string that carries meaning (status or type values, role names, event, route and storage keys, API paths) is a named constant or enum, defined once and imported where it is used. Not covered: import paths, i18n keys, test names, log text.
- Why: a typo in a repeated literal fails silently, and a rename means hunting every copy.
- Enforced by: review
- Example: `note.status === NOTE_STATUS.archived`, not `note.status === 'archived'`.

## R-026 — Every change has a test
- Applies to: all
- Rule: every behaviour change has a test that fails without it, and every new or changed exported function, hook and component has its own unit test. Non-exported helpers are tested through the export that uses them.
- Why: untested code breaks silently on the next change.
- Enforced by: review
- Example: a new `formatWordCount()` comes with tests for the normal case and its edges (zero, very long, non-ASCII).

## R-027 — Don't repeat yourself
- Applies to: all
- Rule: the same logic, value or markup lives in one place. When a change would write it a second time, extract it and use it in both places (or reuse the existing one, R-020). Code that only looks alike but changes for different reasons is not a duplicate.
- Why: copies drift apart, and a fix lands in one copy but not the other.
- Enforced by: review
- Example: two screens computing the same word count call one `countWords()`.

## R-030 — Parse clinical numbers explicitly
- Applies to: main, preload, renderer
- Rule: turn text into numbers with the one shared parser, which handles European formats (`1,5`, `1.234,5`). Never `replace(',', '.')`: it changes only the first comma, so `1,234` reads as `1.234`.
- Why: a misread lab value or dose is a clinical error, not a display bug.
- Enforced by: eslint:no-restricted-syntax + review
- Example: the parser's tests cover `1,5`, `1.234,5` and `1,234`.

## R-031 — One calculation, one unit
- Applies to: all
- Rule: every value in a calculation or comparison is in the same unit. Never compare a normalized value with a raw reference range.
- Why: a value in one unit checked against a range in another flags the wrong result as normal.
- Enforced by: review
- Example: convert the value and the range to the same unit, then compare.

## R-032 — A label describes every row under it
- Applies to: renderer
- Rule: a column header or group label comes from the column definition or config, never from one row's data.
- Why: when one row differs from the rest, the label lies about the others.
- Enforced by: review
- Example: the unit in the header comes from the column definition, not `rows[0].unit`.

## R-033 — A save is never fire-and-forget
- Applies to: all
- Rule: a failed background save shows a notice that stays until the user acts, or retries (R-047). A toast that disappears is not enough.
- Why: the user leaves thinking the data is saved.
- Enforced by: review
- Example: a "Not saved, retry" banner that stays until the save succeeds.

## R-034 — No swallowed errors
- Applies to: main, preload, renderer
- Rule: every fetch, IPC call and promise has a `.catch` or `try` that tells the user or logs. No empty catch blocks, no `.catch(() => {})`.
- Why: a silent failure looks like success.
- Enforced by: eslint:no-restricted-syntax + review
- Example: `.catch((err) => { log.error(err); showError(err); })`.

## R-035 — Escape HTML for print and preview
- Applies to: all
- Rule: every value put into HTML for print or preview goes through the shared escape helper, which escapes `& < > " '`.
- Why: a `<` in a patient name breaks the print, and markup in data runs.
- Enforced by: review
- Example: `` `<td>${escapeHtml(patient.name)}</td>` ``.

## R-036 — No hook after an early return
- Applies to: renderer
- Rule: every hook runs before any `return`, on every render.
- Why: React matches hooks by call order; a skipped hook mixes up state.
- Enforced by: eslint:react-hooks/rules-of-hooks
- Example: move `useEffect` above `if (!patient) return null`.

## R-037 — Nothing leaks after unmount
- Applies to: renderer
- Rule: timers, listeners, subscriptions and pending requests a component starts are cleared in its cleanup, refs are cleared, and nothing is mutated during render.
- Why: a leaked callback updates a screen that is gone, or the next patient's screen.
- Enforced by: review
- Example: `useEffect(() => { const id = setInterval(poll, ms); return () => clearInterval(id); }, [])`.

## R-038 — Guard optional-chain comparisons
- Applies to: main, preload, renderer
- Rule: when both sides of a comparison are optional chains, check that one side exists first.
- Why: `a?.id === b?.id` is true when both are undefined, so "nothing selected" matches "nothing loaded".
- Enforced by: eslint:no-restricted-syntax
- Example: `a != null && a.id === b?.id`.

## R-039 — One handler per Electron event
- Applies to: main
- Rule: before adding `app.on`, `ipcMain.on` or `ipcMain.handle`, search for an existing handler for that event or channel and extend it.
- Why: two `on` handlers both run (double work), and a second `handle` for a channel throws at startup.
- Enforced by: review
- Example: add the new step to the existing `app.on('before-quit')` handler.

## R-040 — A hotfix fixes the root cause
- Applies to: all
- Rule: a fix changes the code where the wrong value is produced, not where it shows. Its test renders the real component with the ticket's payload.
- Why: a symptom patch leaves every other path to the same bug broken.
- Enforced by: review
- Example: reproduce with the ticket's JSON in a component test, then fix the shared function.

## R-041 — No inline styles
- Applies to: renderer
- Level: advisory
- Rule: no `style` prop. Use SCSS with `toRem()`, SCSS variables and the `` styles[`${COMPONENT_CLASS_PREFIX}__x`] `` pattern.
- Why: inline styles skip the theme and can't be overridden.
- Enforced by: eslint:no-restricted-syntax
- Example: ``className={styles[`${COMPONENT_CLASS_PREFIX}__total`]}``.

## R-042 — Name magic numbers and colours
- Applies to: main, preload, renderer
- Level: advisory
- Rule: a number or colour with meaning is a named constant, shared instead of copied. Lint catches colour literals in JSX; the reviewer checks the rest.
- Why: a copied value changes in one place and not the other.
- Enforced by: eslint:no-restricted-syntax + review
- Example: `MAX_RETRIES = 5`, `COLORS.warning`.

## R-043 — Clean JSX and types
- Applies to: main, preload, renderer
- Level: advisory
- Rule: no IIFE in JSX; pure helpers live at module scope, not inside components; no `any`; no `!` on a value that can be null.
- Why: each one hides logic or a null bug from the reader and the type checker.
- Enforced by: eslint:no-restricted-syntax + review
- Example: compute the value before `return`; use `unknown` and narrow it instead of `any`.

## R-044 — Cheap work in hot paths
- Applies to: all
- Level: advisory
- Rule: compile a regex once at module scope, look up in a `Map` or `Set` instead of scanning a list inside a loop, and send bursts of requests through a pool or queue.
- Why: repeated work in loops and request bursts freeze the screen and flood the server.
- Enforced by: review
- Example: `const byId = new Map(items.map((i) => [i.id, i]))` before the loop.

## R-045 — A late answer never replaces newer state
- Applies to: renderer
- Rule: apply an async result only if it still matches the current request (patient, search text). Clearing a selection (the allowClear cross, a mode switch) also clears its stored record.
- Why: the previous patient's data shows up on the current patient.
- Enforced by: review
- Example: compare the patient id (or a request id) before `setState`, or abort the old request.

## R-046 — A save never sends back an old copy
- Applies to: all
- Rule: after a save, replace the cached object with the response (or send only changed fields), and queue saves that overlap.
- Why: a stale copy overwrites a newer change.
- Enforced by: review
- Example: `setNote(await saveNote(changes))`, not a second save of the old object.

## R-047 — Retries have limits
- Applies to: all
- Rule: every retry, replay or poll has a maximum count, a growing delay, and stops on logout and unmount.
- Why: an endless retry floods the server and keeps running after the user left.
- Enforced by: review
- Example: 5 tries, delay doubling from 1 s, cancelled in the effect cleanup and on logout.
