// Run state. The only writer of `phase`.
// Usage:
//   state.mjs init --id <run-id> --type feature|fix|pr-fix --title "<title>" [--ticket <ID>] [--prompt-file <path>]
//   state.mjs get [dotted.key]
//   state.mjs set <dotted.key> <json-value>
//   state.mjs transition <PHASE> [--reason "<why>"] [--override "<why past the cap>"] [--small]
//     (refuses while the evidence the phase files ask for is missing; see evidence.mjs)
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fail, findRoot, readJson, writeJson, runDir, ehDir, activeRunId, now, parseArgs, runPaths, isMain } from './lib.mjs';
import { loadConfig, harnessVersionProblem } from './check-config.mjs';
import { smallRunOf } from './checks.mjs';
// evidence.mjs reads reports through check-review.mjs and check-design.mjs, which import this file back. The cycle is safe:
// no module in it uses an import while loading, only inside functions. (A lazy await import() here deadlocks instead.)
import { evidenceProblems } from './evidence.mjs';

export const TRANSITIONS = {
  DOCS_CHECK: ['SETUP'],
  SETUP: ['GRILL'],
  GRILL: ['DRAFT'],
  DRAFT: ['DESIGN_REVIEW', 'APPROVAL'],
  DESIGN_REVIEW: ['RESOLVE'],
  RESOLVE: ['DESIGN_REVIEW', 'APPROVAL'],
  APPROVAL: ['TESTS_FIRST', 'DRAFT', 'DESIGN_REVIEW'],
  TESTS_FIRST: ['IMPLEMENT', 'DRAFT'],
  IMPLEMENT: ['GATE', 'TESTS_FIRST', 'DRAFT'],
  GATE: ['CODE_REVIEW', 'IMPLEMENT'],
  CODE_REVIEW: ['DOCS_UPDATE', 'IMPLEMENT'],
  DOCS_UPDATE: ['FINISH'],
  FINISH: ['DONE'],
  DONE: [],
  ABORTED: [],
};
// A pr-fix run (fixes from PR review comments) takes the short path. Rework comments leave it as follow-up runs.
export const PR_TRANSITIONS = {
  TRIAGE: ['SPEC', 'REPLIES'],
  SPEC: ['TESTS_FIRST', 'IMPLEMENT'],
  TESTS_FIRST: ['IMPLEMENT', 'SPEC'],
  IMPLEMENT: ['GATE', 'TESTS_FIRST', 'SPEC'],
  GATE: ['CODE_REVIEW', 'IMPLEMENT'],
  CODE_REVIEW: ['REPLIES', 'IMPLEMENT'],
  REPLIES: ['DONE'],
  DONE: [],
  ABORTED: [],
};
export const RUN_TYPES = ['feature', 'fix', 'pr-fix'];
// A trivial run (`--trivial` on /eh:start) skips GRILL and DESIGN_REVIEW: SETUP goes
// straight to DRAFT, and DRAFT goes straight to APPROVAL. The decisions file is still
// written (minimal: prompt + "trivial run: no grill"), and pr.md records the skip.
function transitionsOf(state) {
  if (state.type === 'pr-fix') return PR_TRANSITIONS;
  if (state.trivial) {
    return {
      ...TRANSITIONS,
      SETUP: ['DRAFT', 'GRILL'],
    };
  }
  return TRANSITIONS;
}

// Phase -> file in skills/run/phases/ (the orchestrator's tables; session-start uses it after compaction).
export const PHASE_FILES = {
  DOCS_CHECK: 'docs-check.md', SETUP: 'setup.md', GRILL: 'grill.md', DRAFT: 'draft.md', DESIGN_REVIEW: 'design-review.md',
  RESOLVE: 'resolve-approve.md', APPROVAL: 'resolve-approve.md', TESTS_FIRST: 'tests-first.md', IMPLEMENT: 'implement.md',
  GATE: 'gate.md', CODE_REVIEW: 'code-review.md', DOCS_UPDATE: 'docs-update.md', FINISH: 'finish.md',
};
export const PR_PHASE_FILES = {
  TRIAGE: 'pr-triage.md', SPEC: 'pr-spec.md', TESTS_FIRST: 'pr-tests-first.md', IMPLEMENT: 'implement.md',
  GATE: 'gate.md', CODE_REVIEW: 'code-review.md', REPLIES: 'pr-replies.md',
};
export const phaseFileOf = (state) => (state.type === 'pr-fix' ? PR_PHASE_FILES : PHASE_FILES)[state.phase];
const TERMINAL = ['DONE', 'ABORTED'];
const ROUND_PHASES = { DESIGN_REVIEW: ['design_review', 'design_review_rounds'], IMPLEMENT: ['implement', 'implement_rounds'] };
const PROTECTED_KEYS = ['id', 'type', 'trivial', 'phase', 'phase_history', 'rounds', 'created_at', 'overrides'];

const statePath = (root, id) => join(runDir(root, id), 'state.json');

// One ticket can have several runs, and each run owns docs/<module>/decisions/<run-id>.md in every module it touches. The
// run id comes from the ticket, so a later run of a ticket whose earlier run already has a decisions file (merged, or
// left in this checkout) gets the next free suffix: EH-12-2, EH-12-3, ... Otherwise it would rewrite that file and
// give its ids (EH-12/D-1) a new meaning. Case-insensitive: on Windows and macOS EH-12.md and eh-12.md are one file.
export function freeRunId(root, config, id) {
  const dirs = Object.values(config?.modules ?? {}).map((m) => (m.docs ? join(root, m.docs, 'decisions') : null))
    .filter((d) => d && existsSync(d) && statSync(d).isDirectory());
  const names = new Set(dirs.flatMap((d) => readdirSync(d).map((f) => f.toLowerCase())));
  const taken = (c) => names.has(`${c.toLowerCase()}.md`);
  if (!taken(id)) return id;
  for (let n = 2; ; n++) {
    const c = `${id.slice(0, 64 - `-${n}`.length)}-${n}`;
    if (!taken(c) && !existsSync(runDir(root, c))) return c;
  }
}

export function initRun(root, { id, type, title, ticket = null, prompt = '', trivial = false }) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id || '')) throw new Error('--id: 1-64 chars, letters, digits, dot, dash, underscore');
  if (!RUN_TYPES.includes(type)) throw new Error(`--type: must be ${RUN_TYPES.join(', ')}`);
  if (!title) throw new Error('--title: required');
  // min_harness_version: a config that needs a newer plugin stops here, before anything is written.
  const { config } = loadConfig(root);
  const old = harnessVersionProblem(config);
  if (old) throw new Error(old);
  const active = activeRunId(root);
  if (active) throw new Error(`run ${active} is already active in this checkout. Finish it, or /eh:abort it first.`);
  if (existsSync(runDir(root, id))) throw new Error(`run folder .eh/runs/${id} already exists. Pick another id or /eh:clean ${id}.`);
  id = freeRunId(root, config, id);
  let base = null;
  try { base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* repo without commits */ }
  const t = now();
  const first = type === 'pr-fix' ? 'TRIAGE' : 'DOCS_CHECK';
  const state = {
    id, ticket, type, title,
    modules: { primary: null, others: [], new: [] },
    worktree: null,
    base_commit: base,
    phase: first,
    phase_history: [{ from: null, to: first, at: t, reason: trivial ? 'trivial run started' : 'run started' }],
    rounds: { design_review: 0, implement: 0 },
    locked_tests: [],
    open_items: [],
    overrides: [],
    guard_off: false,
    trivial: Boolean(trivial),
    artifacts: {},
    created_at: t,
    updated_at: t,
  };
  mkdirSync(runDir(root, id), { recursive: true });
  if (prompt) writeFileSync(join(runDir(root, id), 'prompt.md'), prompt);
  writeJson(statePath(root, id), state);
  writeFileSync(join(ehDir(root), 'active'), `${id}\n`);
  return state;
}

export function loadState(root, id = activeRunId(root)) {
  if (!id) throw new Error('no active run in this checkout. Start one with /eh:start.');
  const p = statePath(root, id);
  if (!existsSync(p)) throw new Error(`.eh/active points to ${id}, but ${p} is missing`);
  return readJson(p);
}

function save(root, state) {
  state.updated_at = now();
  writeJson(statePath(root, state.id), state);
}

// small: the caller checked smallRunOf() (check-design.mjs); only then may DRAFT skip design review.
export function transition(root, to, { reason = '', override = '', small = false } = {}, limits) {
  const state = loadState(root);
  const from = state.phase;
  if (TERMINAL.includes(from)) throw new Error(`run ${state.id} is ${from}; no further transitions`);
  if (to !== 'ABORTED') {
    const table = transitionsOf(state);
    if (!(to in table)) throw new Error(`unknown phase ${to}${state.type === 'pr-fix' ? ' for a pr-fix run' : ''}`);
    if (!table[from].includes(to)) throw new Error(`${from} -> ${to} is not allowed. From ${from} the run can go to: ${table[from].join(', ') || 'nothing'} (or ABORTED)`);
  }
  if (from === 'DRAFT' && to === 'APPROVAL' && !small && !state.trivial && !state.phase_history.some((h) => h.to === 'APPROVAL')) {
    throw new Error('DRAFT -> APPROVAL skips design review; it is only allowed for a trivial run (--trivial on /eh:start), a small run (--small) or an amendment of a design that already reached APPROVAL');
  }
  if (to in ROUND_PHASES) {
    const [counter, limitKey] = ROUND_PHASES[to];
    const cap = limits?.[limitKey];
    if (cap && state.rounds[counter] >= cap) {
      if (!override) throw new Error(`CAP: ${counter} round ${state.rounds[counter]} of ${cap} is used up. Ask the user, then pass --override "<reason>" to go past it`);
      state.overrides.push({ at: now(), kind: `${counter}_cap`, round: state.rounds[counter] + 1, reason: override });
    }
    state.rounds[counter] += 1;
  }
  state.phase = to;
  state.phase_history.push({ from, to, at: now(), reason });
  save(root, state);
  if (TERMINAL.includes(to)) rmSync(join(ehDir(root), 'active'), { force: true });
  return state;
}

export function setKey(root, dotted, value) {
  const state = loadState(root);
  const keys = dotted.split('.');
  if (PROTECTED_KEYS.includes(keys[0])) throw new Error(`${keys[0]} is changed only by init/transition`);
  // From TESTS_FIRST on, tests and code are being written: the test locks and the gate's changed lines are counted from
  // base_commit, so moving it would hand the run's own changes to the base (or the base's to the run).
  if (keys[0] === 'base_commit' && state.phase_history?.some((h) => ['TESTS_FIRST', 'IMPLEMENT'].includes(h.to))) {
    throw new Error('base_commit is fixed once the run reaches TESTS_FIRST or IMPLEMENT: the test locks and the gate compare against it');
  }
  // The guard may be turned off and on (cap question, /eh:resume), but every change is logged so it shows in pr.md.
  if (keys[0] === 'guard_off' && Boolean(value) !== Boolean(state.guard_off)) {
    state.overrides.push({ at: now(), kind: value ? 'guard-off' : 'guard-on', phase: state.phase, round: state.rounds.implement, reason: 'set by state.mjs set' });
  }
  let obj = state;
  for (const k of keys.slice(0, -1)) obj = obj[k] ??= {};
  obj[keys.at(-1)] = value;
  save(root, state);
  return state;
}

// Records a user decision to go past a check (accept as-is, extra attempt) without changing phase.
export function logOverride(root, kind, reason) {
  if (!reason) throw new Error('an override needs a reason');
  const state = loadState(root);
  state.overrides.push({ at: now(), kind, phase: state.phase, round: state.rounds.implement, reason });
  save(root, state);
  return state;
}

const getPath = (obj, dotted) => dotted.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);

if (isMain(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const [cmd, ...rest] = args._;
  const root = findRoot();
  try {
    if (cmd === 'init') {
      const prompt = args['prompt-file'] ? readFileSync(args['prompt-file'], 'utf8') : '';
      const s = initRun(root, { id: args.id, type: args.type, title: args.title, ticket: args.ticket === true ? null : args.ticket ?? null, prompt, trivial: args.trivial === true });
      const renamed = s.id !== args.id ? ` (${args.id} already has decisions in a module's decisions/${args.id}.md, from an earlier run of the ticket, so this run is ${s.id})` : '';
      process.stdout.write(`run ${s.id} started at ${s.phase}${renamed}${s.trivial ? ' (trivial: grill and design review will be skipped)' : ''}\n`);
    } else if (cmd === 'get') {
      const s = loadState(root, args.id);
      const v = rest[0] ? getPath(s, rest[0]) : s;
      process.stdout.write(`${typeof v === 'string' ? v : JSON.stringify(v, null, 2)}\n`);
    } else if (cmd === 'set') {
      if (rest.length < 2) throw new Error('usage: set <dotted.key> <json-value>');
      let value;
      try { value = JSON.parse(rest[1]); } catch { value = rest[1]; }
      setKey(root, rest[0], value);
      process.stdout.write(`${rest[0]} set\n`);
    } else if (cmd === 'paths') {
      const { config } = loadConfig(root);
      const p = runPaths(root, config, loadState(root));
      const out = Object.fromEntries(Object.entries(p).map(([k, v]) => [k, typeof v === 'function' ? v('<N>') : v]));
      process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
    } else if (cmd === 'override') {
      if (rest.length < 2) throw new Error('usage: override <kind> "<reason>"');
      logOverride(root, rest[0], rest.slice(1).join(' '));
      process.stdout.write('override logged\n');
    } else if (cmd === 'transition') {
      const { config, errors } = loadConfig(root);
      if (errors.length) throw new Error(`eh.config.json is invalid; run check-config.mjs (${errors[0]})`);
      let small = false;
      if (args.small) {
        const r = smallRunOf(root, config, loadState(root));
        if (!r.small) throw new Error(`not a small run: ${r.why.join('; ')}`);
        small = true;
      }
      const current = loadState(root);
      const missing = evidenceProblems(root, config, current, rest[0]);
      if (missing.length) throw new Error(`${current.phase} -> ${rest[0]} needs evidence first:\n${missing.map((m) => `  - ${m}`).join('\n')}`);
      const s = transition(root, rest[0], { reason: args.reason === true ? '' : args.reason, override: args.override === true ? '' : args.override, small }, config.limits);
      process.stdout.write(`${s.phase_history.at(-1).from} -> ${s.phase} (design rounds ${s.rounds.design_review}, implement rounds ${s.rounds.implement})\n`);
    } else {
      throw new Error('usage: state.mjs init|get|set|transition ...');
    }
  } catch (err) {
    fail(`state: ${err.message}`);
  }
}
