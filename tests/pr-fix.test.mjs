// Run: node --test D:/eh/tests/pr-fix.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { initRun, transition, setKey, loadState, phaseFileOf, logOverride } from '../scripts/state.mjs';
import { evidenceProblems } from '../scripts/evidence.mjs';
import { runPaths } from '../scripts/lib.mjs';
import { decide } from '../scripts/guard.mjs';
import { checkReview, bundleReviews } from '../scripts/check-review.mjs';
import { planFiles } from '../scripts/checks.mjs';
import { collectComments, commentsMarkdown, checkTriage, checkSpec, checkReplies, fixIdsOf } from '../scripts/pr-fix.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const plugin = join(here, '..');
const config = JSON.parse(readFileSync(join(plugin, 'templates', 'eh.config.json'), 'utf8'));
config.modules = { notes: { paths: ['src/renderer/notes/**'], docs: 'docs/notes' } };
config.tests = { unit: ['src/**/*.test.ts'], support: ['src/**/__mocks__/**'] };
const limits = config.limits;

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'eh-pr-'));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  writeFileSync(join(dir, 'eh.config.json'), JSON.stringify(config, null, 2));
  return dir;
}

test('pr-fix state: short path, own first phase, phase files, no design phases', () => {
  const root = repo();
  initRun(root, { id: 'pr-12', type: 'pr-fix', title: 'PR #12: x' });
  assert.equal(loadState(root).phase, 'TRIAGE');
  assert.equal(phaseFileOf(loadState(root)), 'pr-triage.md');
  assert.throws(() => transition(root, 'DRAFT', {}, limits), /unknown phase DRAFT for a pr-fix run/);
  assert.throws(() => transition(root, 'IMPLEMENT', {}, limits), /TRIAGE -> IMPLEMENT is not allowed/);
  for (const p of ['SPEC', 'TESTS_FIRST', 'IMPLEMENT', 'GATE']) transition(root, p, {}, limits);
  assert.equal(phaseFileOf(loadState(root)), 'gate.md', 'shared phase files are reused');
  assert.throws(() => transition(root, 'DOCS_UPDATE', {}, limits), /unknown phase/);
  for (const p of ['CODE_REVIEW', 'REPLIES', 'DONE']) transition(root, p, {}, limits);
  assert.equal(existsSync(join(root, '.eh', 'active')), false);

  const r2 = repo();
  initRun(r2, { id: 'pr-13', type: 'pr-fix', title: 't' });
  transition(r2, 'REPLIES', { reason: 'nothing to fix' }, limits);
  transition(r2, 'DONE', {}, limits);
  // The implement cap still applies.
  const r3 = repo();
  initRun(r3, { id: 'pr-14', type: 'pr-fix', title: 't' });
  for (const p of ['SPEC', 'IMPLEMENT']) transition(r3, p, {}, limits);
  for (let i = 2; i <= limits.implement_rounds; i++) { transition(r3, 'GATE', {}, limits); transition(r3, 'IMPLEMENT', {}, limits); }
  transition(r3, 'GATE', {}, limits);
  assert.throws(() => transition(r3, 'IMPLEMENT', {}, limits), /CAP:/);
  // feature/fix runs keep their own table.
  const r4 = repo();
  initRun(r4, { id: 'f', type: 'fix', title: 't' });
  assert.equal(loadState(r4).phase, 'DOCS_CHECK');
  assert.throws(() => transition(r4, 'TRIAGE', {}, limits), /unknown phase TRIAGE/);
  assert.throws(() => initRun(repo(), { id: 'x', type: 'chore', title: 't' }), /feature, fix, pr-fix/);
});

test('pr-fix paths: spec and triage live in the run folder; guard hides triage and raw comments from agents', () => {
  const root = repo();
  initRun(root, { id: 'pr-12', type: 'pr-fix', title: 't' });
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  const p = runPaths(root, config, loadState(root));
  assert.equal(p.design, join(root, '.eh/runs/pr-12/spec.md'));
  assert.equal(p.decisions, join(root, '.eh/runs/pr-12/triage.md'));
  assert.equal(p.reviews, null);
  assert.equal(bundleReviews(root, config, loadState(root)), 0, 'nothing is bundled into docs/');
  const run = (payload) => decide({ root, config, state: loadState(root), lockedFiles: [], payload: { cwd: root, ...payload } }).allow;
  const read = (agent, f) => run({ tool_name: 'Read', tool_input: { file_path: join(root, f) }, agent_type: agent });
  const write = (f, agent) => run({ tool_name: 'Write', tool_input: { file_path: join(root, f) }, ...(agent ? { agent_type: agent } : {}) });
  assert.equal(write('.eh/runs/pr-12/triage.md'), true, 'main writes triage in TRIAGE');
  assert.equal(write('src/renderer/notes/total.ts'), false, 'main never writes code');
  for (const agent of ['eh:eh-implementer', 'eh:eh-test-writer', 'eh:eh-code-reviewer', 'general-purpose']) {
    assert.equal(read(agent, '.eh/runs/pr-12/triage.md'), false, `${agent} may not read triage`);
    assert.equal(read(agent, '.eh/runs/pr-12/pr-comments.json'), false, `${agent} may not read raw comments`);
    assert.equal(read(agent, '.eh/runs/pr-12/prompt.md'), false);
  }
  assert.equal(read('eh:eh-implementer', '.eh/runs/pr-12/spec.md'), true);
  for (const ph of ['SPEC', 'IMPLEMENT']) transition(root, ph, {}, limits);
  assert.equal(write('src/renderer/notes/total.ts', 'eh:eh-implementer'), true);
  assert.equal(write('src/renderer/notes/total.test.ts', 'eh:eh-implementer'), false, 'implementer never writes tests');
});

test('pr-fix evidence: no test work, no source changes, clean review to REPLIES; tests first needs baseline and locks', () => {
  const root = repo();
  initRun(root, { id: 'pr-12', type: 'pr-fix', title: 't' });
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  const p = runPaths(root, config, loadState(root));
  const problems = (to) => evidenceProblems(root, config, loadState(root), to);
  const go = (to) => { assert.deepEqual(problems(to), [], `${loadState(root).phase} -> ${to}`); transition(root, to, {}, limits); };
  go('SPEC');
  writeFileSync(p.baseline, '{}');
  writeFileSync(p.locks, '{"at":"x","files":{}}');
  go('IMPLEMENT'); // spec ready, no test work (locks.mjs lock --no-tests)
  go('GATE'); // no source changes
  assert.match(problems('CODE_REVIEW').join(), /no gate-r1.json/);
  writeFileSync(p.gate(1), JSON.stringify({ round: 1, pass: true, new_failures: [] }));
  go('CODE_REVIEW');
  assert.match(problems('REPLIES').join(), /no code-r1.md/);
  const report = (rows) => `---\nkind: code\nround: 1\nverdict: ${rows ? 'changes-required' : 'approve'}\n---\n| ID | Severity | Location | Reference | Finding | Required change | Resolution |\n|---|---|---|---|---|---|---|\n${rows}`;
  writeFileSync(p.codeReview(1), report('| CF-1-1 | blocker | src/a.ts:4 | C-1 | still nested | early return | |\n'));
  assert.match(problems('REPLIES').join(), /1 blocker and 0 major/);
  writeFileSync(p.codeReview(1), report(''));
  go('REPLIES');
  go('DONE');

  const r2 = repo();
  initRun(r2, { id: 'pr-13', type: 'pr-fix', title: 't' });
  assert.deepEqual(evidenceProblems(r2, config, loadState(r2), 'REPLIES'), [], 'nothing to fix: straight to replies');
  for (const ph of ['SPEC', 'TESTS_FIRST']) transition(r2, ph, {}, limits);
  assert.equal(evidenceProblems(r2, config, loadState(r2), 'IMPLEMENT').length, 2, 'baseline and locks');
  assert.deepEqual(evidenceProblems(r2, config, loadState(r2), 'SPEC'), [], 'amending the spec needs no evidence');
  for (const ph of ['SPEC', 'IMPLEMENT', 'GATE']) transition(r2, ph, {}, limits);
  logOverride(r2, 'gate-fail', 'user: accept as-is');
  writeFileSync(runPaths(r2, config, loadState(r2)).gate(1), JSON.stringify({ round: 1, pass: false, new_failures: [{ check: 'lint', fp: 'x' }] }));
  assert.deepEqual(evidenceProblems(r2, config, loadState(r2), 'CODE_REVIEW'), [], 'accept as-is at the gate');
});

const gh = {
  pr: { number: 12, title: 'NOTE-7 totals', author: { login: 'dev' }, commits: [{ committedDate: '2026-11-20T10:00:00Z' }] },
  threads: [
    { id: 'T2', isResolved: false, isOutdated: true, path: 'src/b.ts', line: null, originalLine: 9, comments: { nodes: [{ databaseId: 2, author: { login: 'rev' }, body: 'bug here ', url: 'u2', createdAt: '2026-11-21T00:00:00Z' }, { databaseId: 3, author: { login: 'dev' }, body: 'why?', url: 'u3', createdAt: '2026-11-21T01:00:00Z' }] } },
    { id: 'T1', isResolved: false, isOutdated: false, path: 'src/a.ts', line: 4, comments: { nodes: [{ databaseId: 1, author: { login: 'rev' }, body: 'nested ternary', url: 'u1', createdAt: '2026-11-21T00:00:00Z' }] } },
    { id: 'T0', isResolved: true, path: 'src/a.ts', line: 1, comments: { nodes: [{ databaseId: 9, author: { login: 'rev' }, body: 'done', url: 'u9' }] } },
  ],
  reviews: [
    { databaseId: 20, author: { login: 'rev' }, body: 'please redo the export', state: 'CHANGES_REQUESTED', url: 'r20', submittedAt: '2026-11-21T00:00:00Z' },
    { databaseId: 21, author: { login: 'rev' }, body: 'old note', state: 'COMMENTED', url: 'r21', submittedAt: '2026-11-19T00:00:00Z' },
    { databaseId: 22, author: { login: 'rev' }, body: '', state: 'COMMENTED', url: 'r22', submittedAt: '2026-11-21T00:00:00Z' },
  ],
  conversation: [
    { databaseId: 30, author: { __typename: 'Bot', login: 'ci' }, body: 'coverage 80%', url: 'c30', createdAt: '2026-11-21T00:00:00Z' },
    { databaseId: 31, author: { login: 'dev' }, body: 'pushed fixes', url: 'c31', createdAt: '2026-11-21T00:00:00Z' },
    { databaseId: 32, author: { login: 'lead' }, body: 'why not reuse sum()?', url: 'c32', createdAt: '2026-11-22T00:00:00Z' },
  ],
};

test('pr-fix comments: unresolved threads by file, fresh summaries by others, no bots, numbered C-1..', () => {
  const { comments, skipped } = collectComments(gh);
  assert.deepEqual(comments.map((c) => [c.id, c.kind, c.path ?? c.url]), [['C-1', 'inline', 'src/a.ts'], ['C-2', 'inline', 'src/b.ts'], ['C-3', 'review', 'r20'], ['C-4', 'conversation', 'c32']]);
  assert.equal(skipped, 1, 'the review from before the last commit is left out');
  assert.equal(comments[1].line, 9, 'outdated threads fall back to the original line');
  assert.equal(comments[1].replies[0].body, 'why?');
  assert.equal(collectComments(gh, { all: true }).comments.length, 5);
  const md = commentsMarkdown({ ...gh.pr, url: 'https://github.com/o/r/pull/12', headRefName: 'b', baseRefName: 'main' }, comments, skipped);
  assert.match(md, /## C-2 · src\/b\.ts:9 \(outdated/);
  assert.match(md, /1 older review\/conversation comment\(s\) left out/);
});

const decisions = [1, 2, 3, 4, 5].map((n) => `### T-${n} — C-${n}: plan?\n- Question: the comment and the plan\n- Answer: as planned\n- Source: user\n`).join('\n');
const triage = (rows, { followup = '- F-1 (C-3): redo the export from review of PR #12', status = 'complete' } = {}) => `---
run: pr-12
pr: 12
status: ${status}
---
# PR #12 triage

## Comments
| C | Location | Kind | Verdict | Action | Plan | Note | Agreed |
|---|----------|------|---------|--------|------|------|--------|
${rows}

## Decisions
${decisions}
### T-6 — read from code
- Question: is it cached?
- Answer: yes
- Source: confirmed-code (src/b.ts:30)

## Follow-up runs
${followup}
`;
const okRows = `| C-1 | src/a.ts:4 | minor | valid | fix | src/a.ts: early return | R-031 | T-1 |
| C-2 | src/b.ts:9 | bug | valid | fix | red test for [], then initial value 0 | empty list | T-2 |
| C-3 | review | rework | valid | follow-up | follow-up run F-1 | | T-3 |
| C-4 | conversation | question | wrong | reply | answer: sum() rounds differently | | T-4 |`;
const ids = ['C-1', 'C-2', 'C-3', 'C-4'];

test('pr-fix triage: one row and one plan per comment, each agreed by the dev', () => {
  const ok = checkTriage(triage(okRows), ids);
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.summary.fix, { minor: 1, bug: 1, test: 0 });
  assert.equal(ok.summary['follow-up'], 1);
  const errs = (rows, list = ids, opts) => checkTriage(triage(rows, opts), list).errors.join('\n');
  assert.match(errs(okRows.split('\n').slice(0, 3).join('\n')), /C-4: no row/);
  // Consent: required for every comment once the triage closes; while it runs, missing ones are counted as pending.
  const noConsent = okRows.replace('| R-031 | T-1 |', '| R-031 | |');
  assert.match(errs(noConsent), /1 comment\(s\) without the user's consent/);
  const open = checkTriage(triage(noConsent, { status: 'in-progress' }), ids);
  assert.deepEqual([open.errors, open.summary.pending], [[], 1]);
  assert.match(errs(okRows.replace('| R-031 | T-1 |', '| R-031 | T-6 |')), /C-1: Agreed must be the T-id where the user agreed/, 'a decision read from code is not consent');
  assert.match(errs(okRows.replace('| R-031 | T-1 |', '| R-031 | T-9 |')), /T-9 is not in ## Decisions/);
  assert.match(errs(okRows.replace('src/a.ts: early return', '')), /C-1: Plan is empty/);
  // Skips and wrong verdicts are always the dev's call.
  const skip = okRows.replace('| fix | src/a.ts: early return | R-031 | T-1 |', '| skip | no change | R-031 | |');
  assert.match(checkTriage(triage(skip, { status: 'in-progress' }), ids).errors.join(), /C-1: skip needs the user's decision/);
  assert.deepEqual(checkTriage(triage(skip.replace('| R-031 | |', '| R-031 | T-1 |')), ids).errors, []);
  assert.match(checkTriage(triage(okRows.replace('| | T-4 |', '| | |'), { status: 'in-progress' }), ids).errors.join(), /C-4: verdict wrong needs/);
  assert.match(errs(okRows.replace('rework | valid | follow-up', 'rework | valid | fix')), /only minor, bug and test/);
  assert.match(errs(okRows.replace('| bug | valid |', '| bug | unclear |')), /still unclear/);
  assert.match(errs(okRows, ids, { followup: '- F-1 (C-9): other' }), /C-3: Action follow-up but no F-item/);
  assert.match(errs(okRows, ids, { followup: '- F-1: no ids' }), /must look like/);
  assert.match(errs(okRows, ['C-1', 'C-2', 'C-3']), /C-4: not a comment of this PR/);
  assert.match(checkTriage(triage(okRows).replace('| Plan | Note | Agreed |', '| Note |'), ids).errors.join(), /columns must be/);
  const info = `${okRows}
| C-5 | review | info | valid | none | nothing to do (approval) | | T-5 |`;
  assert.deepEqual(checkTriage(triage(info), [...ids, 'C-5']).errors, [], 'approvals need nothing but a yes');
  assert.match(errs(info.replace('info | valid | none', 'minor | valid | none'), [...ids, 'C-5']), /Action none is for info/);
  assert.deepEqual([...fixIdsOf(triage(okRows))], [['C-1', 'minor'], ['C-2', 'bug']]);
});

const spec = (over = {}) => `---
run: pr-12
type: pr-fix
pr: 12
modules: [notes]
status: ready
---
# PR #12: review fixes

## Comments
### C-1 — minor — src/a.ts:4
> nested ternary
Change: early return instead (R-031)

### C-2 — bug — src/b.ts:9
> bug here
Change: return 0 for an empty list. Cause: reduce without initial value at src/b.ts:9

## Acceptance criteria
${over.acs ?? '- **AC-1** Given an empty list, when the total is computed, then it is 0. (C-2)'}

## Test plan
| AC | Level | File | Proof | Expect |
|----|-------|------|-------|--------|
${over.plan ?? '| AC-1 | unit | src/b.test.ts | total([]) is 0 | red |'}

## Test changes
None.

## Detailed Implementation Plan
${over.impl ?? '- `src/a.ts`: C-1 early return\n- `src/b.ts`: C-2 initial value 0'}

## Non-Goals
- C-3 follow-up F-1; C-4 reply only.

## Rules in play
R-031
`;

test('pr-fix spec: quotes each fixed comment, bugs get red tests, every code fix is in the plan', () => {
  const fixIds = new Map([['C-1', 'minor'], ['C-2', 'bug']]);
  const ok = checkSpec(spec(), { fixIds, rIds: new Set(['R-031']) });
  assert.deepEqual(ok.errors, []);
  assert.deepEqual([ok.summary.tests, ok.summary.source], [true, true]);
  assert.deepEqual(planFiles(spec()), ['src/a.ts', 'src/b.ts'], 'the baseline reads the plan files from the spec');
  const errs = (over, f = fixIds) => checkSpec(spec(over), { fixIds: f, rIds: new Set(['R-031']) }).errors.join('\n');
  assert.match(errs({ plan: '| AC-1 | unit | src/b.test.ts | total([]) is 0 | green |' }), /a bug's test must be red/);
  assert.match(errs({ acs: 'None.', plan: '' }), /C-2: a bug needs an AC/);
  assert.match(errs({ impl: '- `src/b.ts`: C-2 initial value 0' }), /C-1: not in ## Detailed Implementation Plan/);
  assert.match(errs({}, new Map([...fixIds, ['C-5', 'test']])), /C-5: triage says fix/);
  assert.match(errs({}, new Map([['C-1', 'bug'], ['C-2', 'bug']])), /C-1: kind minor here but bug in triage/);
  assert.match(errs({ acs: '- **AC-1** Given an empty list, when computed, then 0.' }), /must cite the comment/);
  const onlyTests = checkSpec(spec({ acs: 'None.', plan: '', impl: 'None.' }).replace(/### C-1[\s\S]*?(?=## Acceptance)/, '### C-1 — test — src/a.test.ts:4\n> name the case\nChange: rename\n\n').replace('## Test changes\nNone.', '## Test changes\n- C-1: `src/a.test.ts`: rename the case'), { fixIds: new Map([['C-1', 'test']]) });
  assert.deepEqual(onlyTests.errors, []);
  assert.deepEqual([onlyTests.summary.tests, onlyTests.summary.source], [true, false]);
});

test('pr-fix replies: one per comment with a known status; code review accepts C-n references', () => {
  const md = ids.map((c, i) => `## ${c} — ${['fixed', 'fixed', 'follow-up', 'answered'][i]}\nhttps://github.com/o/r/pull/12#c${i}\nText ${i}.\n`).join('\n');
  assert.deepEqual(checkReplies(md, ids).errors, []);
  assert.deepEqual(checkReplies(md, ids).summary, { fixed: 2, 'not-changed': 0, 'follow-up': 1, answered: 1 });
  assert.match(checkReplies(md.replace(/## C-4[\s\S]*$/, ''), ids).errors.join(), /C-4: no/);
  assert.deepEqual(checkReplies(md, [...ids, 'C-5'], { optional: ['C-5'] }).errors, [], 'info comments need no reply');
  assert.match(checkReplies(md.replace('Text 0.', ''), ids).errors.join(), /C-1: reply text is empty/);
  assert.match(checkReplies(md.replace('— answered', '— done'), ids).errors.join(), /status must be/);
  const review = `---\nkind: code\nround: 1\nverdict: changes-required\n---\n| ID | Severity | Location | Reference | Finding | Required change | Resolution |\n|---|---|---|---|---|---|---|\n| CF-1-1 | major | src/a.ts:4 | C-1 | still nested | early return | |\n`;
  assert.equal(checkReview(review).summary.major, 1, 'a finding citing a PR comment is kept');
});
