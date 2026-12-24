// Run: node --test D:/eh/tests/run.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, copyFileSync, utimesSync, rmSync, renameSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { checkDecisionsFile, checkDesignFile, checklistItems, decisionStatuses } from '../scripts/check-design.mjs';
import { checkReview, bundleReviews, checklistIds } from '../scripts/check-review.mjs';
import { decide, segments, runsPluginScript } from '../scripts/guard.mjs';
import { initRun, transition, setKey, loadState, logOverride } from '../scripts/state.mjs';
import { planFiles, runnerOf, smallRun } from '../scripts/checks.mjs';
import { makeChecklist } from '../scripts/make-checklist.mjs';
import { chunkFiles, frontMatter, worktreeTree, treeDiff, matchesGlobs, runPaths, filesAtBase, diffCounts } from '../scripts/lib.mjs';
import { runGate } from '../scripts/gate.mjs';
import { lock, verify, relock, readLocks } from '../scripts/locks.mjs';
import { detachTypecheck, takeBaseline } from '../scripts/baseline.mjs';
import { evidenceProblems } from '../scripts/evidence.mjs';
import { forbiddenDecisionChanges } from '../scripts/check-docs.mjs';
import { buildPr } from '../scripts/pr-summary.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const plugin = join(here, '..');
const config = JSON.parse(readFileSync(join(plugin, 'templates', 'eh.config.json'), 'utf8'));
config.modules = { notes: { paths: ['src/renderer/notes/**'], docs: 'docs/notes' } };
config.tests = { unit: ['src/**/*.test.ts'], support: ['src/**/__mocks__/**'] };

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'eh-run-'));
  const g = (...a) => execFileSync('git', a, { cwd: dir });
  g('init', '-q');
  writeFileSync(join(dir, 'eh.config.json'), JSON.stringify(config, null, 2));
  writeFileSync(join(dir, '.gitignore'), '.eh/\n');
  mkdirSync(join(dir, 'src/renderer/notes/__mocks__'), { recursive: true });
  writeFileSync(join(dir, 'src/renderer/notes/total.ts'), 'export const total = 1;\n');
  writeFileSync(join(dir, 'src/renderer/notes/__mocks__/api.ts'), 'export {};\n');
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  return dir;
}

const items = checklistItems(config);
const goodDecisions = (final) => `---
run: r1
ticket: none
type: fix
modules: [notes]
status: in-progress
---
# r1: decisions

## Prompt
total wrong

## Context found
- src/renderer/notes/total.ts

## Decisions

### G-01 — Root cause
- Question: Is rounding the cause?
- Answer: Yes
- Why: matches the report
- Source: confirmed-code (src/renderer/notes/total.ts:1)
- Scope: durable

## Coverage
| # | Item | Status | Ref |
|---|------|--------|-----|
${items.map((it, i) => `| ${it.num} | x | ${i === 0 ? 'answered' : 'n/a'} | ${i === 0 ? 'G-01' : 'not relevant'} |`).join('\n')}

## Open items

## Summary
${final ? 'Fix rounding.' : ''}
`;

test('grill checklist: a path reads the repo file by heading number, a missing file falls back to the template, a list appends', () => {
  const tpl = checklistItems({ grill_checklist: [] });
  assert.ok(tpl.length >= 10, 'the template has its ## N. items');
  assert.deepEqual(tpl.slice(0, 2).map((x) => x.num), [1, 2]);
  const dir = mkdtempSync(join(tmpdir(), 'eh-checklist-'));
  mkdirSync(join(dir, 'docs'));
  writeFileSync(join(dir, 'docs', 'grill-checklist.md'), '# Grill checklist\n\nIntro.\n\n## 1. Processes and IPC\n\nBody.\n\n## 4. Offline\n\n## 12. Team item\n');
  const repo = checklistItems({ grill_checklist: 'docs/grill-checklist.md' }, dir);
  assert.deepEqual(repo, [{ num: 1, title: 'Processes and IPC' }, { num: 4, title: 'Offline' }, { num: 12, title: 'Team item' }], 'the repo file, not the path split into letters');
  assert.deepEqual(checklistItems({ grill_checklist: 'docs/none.md' }, dir), tpl, 'missing file: the template');
  const extra = checklistItems({ grill_checklist: ['Audit log?'] });
  assert.deepEqual(extra.at(-1), { num: tpl.at(-1).num + 1, title: 'Audit log?' });
  // Coverage rows match the heading numbers, gaps included.
  const md = goodDecisions(true).replace(/## Coverage[\s\S]*?(?=\n## Open items)/, '## Coverage\n| # | Item | Status | Ref |\n|---|------|--------|-----|\n| 1 | x | answered | G-01 |\n| 4 | x | n/a | offline-only app |\n| 12 | x | n/a | no |\n');
  assert.deepEqual(checkDecisionsFile(md, repo, { final: true }), []);
  assert.match(checkDecisionsFile(md.replace('| 12 | x | n/a | no |\n', ''), repo, { final: true }).join('\n'), /coverage: item 12 "Team item" has no row/);
});

test('decisions: valid file passes final check; missing coverage and bad source fail', () => {
  assert.deepEqual(checkDecisionsFile(goodDecisions(true), items, { final: true }), []);
  const bad = goodDecisions(false).replace('confirmed-code (src/renderer/notes/total.ts:1)', 'I think so').replace(/\| 2 \|.*\n/, '');
  const errs = checkDecisionsFile(bad, items, { final: true }).join('\n');
  assert.match(errs, /G-01: Source must be/);
  assert.match(errs, /coverage: item 2/);
  assert.match(errs, /Summary is empty/);
  assert.match(checkDecisionsFile(`${goodDecisions(true)}`.replace('## Open items', '## Open items\n- O-1 (blocking): who knows'), items, { final: true }).join('\n'), /blocking open item/);
});

const design = (extra = '') => `---
run: r1
type: fix
modules: [notes]
status: draft
decisions: r1-decisions.md
---
# Fix total

## Overview
x
## The Problem
x
## Goals
x
## Non-Goals
x
## Technical Plan (Architecture)
x
## Alternatives Considered
x
## Detailed Implementation Plan
#### 1. \`src/renderer/notes/total.ts\` (Modify)
## Root cause
Rounding in src/renderer/notes/total.ts:1, confirmed in G-01.
## Acceptance criteria
- **AC-1** Given a balance of 0.005, when the total renders, then it shows 0.01. (G-01)
## Test plan
| AC | Level | File | Proof |
|----|-------|------|-------|
| AC-1 | unit | src/renderer/notes/total.test.ts | total(0.005) is 0.01 |
## Process and IPC impact
None.
## Rules in play
R-024
## Docs impact
None.
${extra}`;
const ctx = { type: 'fix', gIds: new Set(['G-01']), dIds: new Map([['D-001', 'superseded by D-002']]), rIds: new Set(['R-024']) };

test('design: valid fix design passes; untraced AC, missing test row, bad refs fail', () => {
  assert.deepEqual(checkDesignFile(design(), ctx), []);
  const bad = design('## Extra\nWe add a workaround here.\n')
    .replace('(G-01)', '')
    .replace('| AC-1 | unit |', '| AC-9 | e2e |')
    .replace('R-024', 'R-999 D-001');
  const errs = checkDesignFile(bad, ctx).join('\n');
  assert.match(errs, /AC-1: must cite/);
  assert.match(errs, /AC-1: no row in the Test plan/);
  assert.match(errs, /AC-9 is not an acceptance criterion/);
  assert.match(errs, /Level must be unit, component or manual/);
  assert.match(errs, /R-999 is not in/);
  assert.match(errs, /workaround line/);
  assert.match(checkDesignFile(design().replace('status: draft', 'status: approved'), ctx).join('\n'), /approved needs approved_by/);
});

test('planFiles reads backticked paths from the implementation plan', () => {
  assert.deepEqual(planFiles(design()), ['src/renderer/notes/total.ts']);
});

test('review: drops minor findings without location/reference, sends blocker and major ones back, counts the rest', () => {
  const md = `---
kind: code
round: 2
verdict: changes-required
---
# Code review r2

| ID | Severity | Location | Reference | Finding | Required change | Resolution |
|----|----------|----------|-----------|---------|-----------------|------------|
| CF-2-1 | major | src/a.ts:4 | R-012 | unchecked | validate | |
| CF-2-2 | minor | src/a.ts | R-022 | no line | x | |
| CF-2-3 | blocker | src/b.ts:9 | none | no ref | x | |
| CF-2-4 | minor | src/c.ts:1 | AC-1 | ok | x | rejected: not a bug |
`;
  const r = checkReview(md);
  // A blocker without evidence is an error the reviewer must fix, never a silent drop.
  assert.deepEqual(r.errors, ['CF-2-3: Reference must be AC-n, R-NNN, D-NNN, <run-id>/D-n, G-NN or C-n']);
  assert.equal(r.summary.dropped, 1);
  assert.equal(r.summary.major, 1);
  assert.equal(r.summary.blocker, 1);
  assert.equal(r.summary.unresolved, 2);
  assert.match(r.rewritten, /dropped: 1/);
  assert.doesNotMatch(r.rewritten, /CF-2-2/);
  assert.match(r.rewritten, /CF-2-3/, 'the blocker stays in the report');
  assert.match(checkReview(md.replace('| src/b.ts:9 |', '| src/b.ts |')).errors.join(), /CF-2-3: Location needs file:line/);
  const unknown = checkReview(md.replace('| CF-2-2 | minor |', '| CF-2-2 | low |')).errors.join();
  assert.match(unknown, /CF-2-2: Location needs file:line/, 'an unknown severity is never a way to lose a finding');
  assert.match(unknown, /CF-2-2: severity must be/);
  assert.match(checkReview(md.replace('changes-required', 'approve')).errors.join(), /approve is not allowed/);
  const design = md.replace('kind: code', 'kind: design').replace('verdict: changes-required', 'verdict: findings').replace(/CF-2-(\d)/g, 'DF-$1').replace('| none |', '| lens:testability |');
  assert.equal(checkReview(design).summary.dropped, 0);
  assert.match(checkReview(design.replace('| lens:testability |', '| none |')).errors.join(), /DF-3: Reference must be .*lens:/);
  // Every checklist R-id needs its own status line.
  const withList = `${md.replace('| none |', '| AC-2 |')}\n## Checklist\n- R-012 fail (CF-2-1)\n- R-020 n/a\n- R-022 unchanged since r1\n`;
  assert.deepEqual(checkReview(withList, ['R-012', 'R-020', 'R-022']).errors, []);
  assert.match(checkReview(withList, ['R-012', 'R-031', 'R-045']).errors.join(), /no pass\/fail\/n\/a line for R-031, R-045/);
  assert.deepEqual(checkReview(design, ['R-031']).errors, []);
});

test('decisions: a G-entry Source may be an old D-NNN or a new <run-id>/D-n; a bare D-n is not a decision id', () => {
  const src = (s) => checkDecisionsFile(goodDecisions(true).replace('confirmed-code (src/renderer/notes/total.ts:1)', s), items, { final: true });
  assert.deepEqual(src('EH-1/D-2'), []);
  assert.deepEqual(src('EH-4721-releves-filters/D-1'), []);
  assert.deepEqual(src('D-003'), []);
  assert.deepEqual(src('user'), []);
  assert.match(src('D-1').join('\n'), /G-01: Source must be "user", "confirmed-code \(path:line\)", "D-NNN" or "<run-id>\/D-n"/);
});

test('design: ACs cite old and new decisions; an unknown or superseded new id is named; a fix Root cause keeps path:line', () => {
  const dIds = new Map([['D-003', 'active'], ['EH-1/D-2', 'active'], ['EH-1/D-1', 'superseded by EH-2/D-1']]);
  const c = { ...ctx, dIds };
  assert.deepEqual(checkDesignFile(design().replace('(G-01)', '(D-003, EH-1/D-2)'), c), [], 'an AC may cite only decisions');
  assert.deepEqual(checkDesignFile(design().replace('(G-01)', '(G-01, EH-1/D-2)'), c), []);
  assert.match(checkDesignFile(design().replace('(G-01)', '(EH-9/D-1)'), c).join('\n'), /AC-1: EH-9\/D-1 is not a decision of any module \(DECISIONS\.md or decisions\/\)/);
  assert.match(checkDesignFile(design().replace('(G-01)', '(EH-1/D-1)'), c).join('\n'), /AC-1: EH-1\/D-1 is superseded by EH-2\/D-1/);
  assert.match(checkDesignFile(design().replace('(G-01)', '(D-009)'), c).join('\n'), /AC-1: D-009 is not a decision of any module/);
  // Line numbers stay allowed in designs: the Root cause names path:line.
  assert.match(design(), /## Root cause\nRounding in src\/renderer\/notes\/total\.ts:1,/);
  assert.deepEqual(checkDesignFile(design().replace('total.ts:1,', 'total.ts:1-3 (see also lines 10-20, #L4),'), c), []);
});

test('review: a Reference may be a new <run-id>/D-n or an old D-NNN', () => {
  for (const ref of ['EH-1/D-2', 'EH-4721-releves-filters/D-1', 'D-003']) {
    assert.deepEqual(checkReview(codeReport(1, `| CF-1-1 | major | src/a.ts:3 | ${ref} | x | y | |\n`)).errors, [], ref);
  }
});

test('pr.md: Decisions added lists this run\'s decisions file in each module, with what each entry supersedes', () => {
  const root = repo();
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  const section = () => /## Decisions added\n([\s\S]*?)\n\n## /.exec(buildPr(root, config, loadState(root)))[1];
  assert.equal(section(), 'None.');
  mkdirSync(join(root, 'docs/notes/decisions'), { recursive: true });
  writeFileSync(join(root, 'docs/notes/DECISIONS.md'), '# notes: decisions\n\n## D-001 — Floats for money\n- Date: 2026-01-01 · Ticket: none · Status: active\n- Decision: x\n- Why: y\n');
  writeFileSync(join(root, 'docs/notes/decisions/r1.md'), '# notes: decisions of r1\n\n## r1/D-1 — Cents for money\n- Date: 2026-12-01 · Ticket: none\n- Supersedes: D-001\n- Decision: x\n- Why: y\n\n## r1/D-2 — Round half up\n- Date: 2026-12-01 · Ticket: none\n- Decision: x\n- Why: y\n');
  writeFileSync(join(root, 'docs/notes/decisions/r0.md'), '# notes: decisions of r0\n\n## r0/D-1 — Other run\n- Date: 2026-11-01 · Ticket: none\n- Decision: x\n- Why: y\n');
  assert.equal(section(), '- notes: r1/D-1 — Cents for money (supersedes D-001)\n- notes: r1/D-2 — Round half up');
});

test('guard: DECISIONS.md is frozen for everyone; a run writes only its own decisions/<run-id>.md', () => {
  const root = repo();
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  const w = (file, agent, tool = 'Write') => decide({ root, config, state: loadState(root), lockedFiles: [], payload: { cwd: root, tool_name: tool, tool_input: { file_path: join(root, file) }, ...(agent ? { agent_type: agent } : {}) } });
  assert.match(w('docs/notes/DECISIONS.md').reason ?? '', /frozen/, 'frozen in DOCS_CHECK too');
  for (const p of ['SETUP', 'GRILL', 'DRAFT', 'DESIGN_REVIEW', 'RESOLVE', 'APPROVAL', 'TESTS_FIRST', 'IMPLEMENT', 'GATE', 'CODE_REVIEW', 'DOCS_UPDATE']) transition(root, p, {}, config.limits);
  for (const [agent, tool] of [[undefined, 'Write'], [undefined, 'Edit'], ['eh:eh-docs-updater', 'Write'], ['eh:eh-docs-updater', 'Edit']]) {
    const r = w('docs/notes/DECISIONS.md', agent, tool);
    assert.equal(r.allow, false, `${agent ?? 'main'} ${tool}`);
    assert.match(r.reason, /frozen/);
    assert.match(r.reason, /docs\/notes\/decisions\/r1\.md/, 'names the file to write instead');
  }
  assert.equal(w('docs/notes/decisions/r1.md', 'eh:eh-docs-updater').allow, true);
  assert.equal(w('docs/notes/decisions/r1.md').allow, true, 'the main session in DOCS_UPDATE too');
  assert.equal(w('docs/notes/ARCHITECTURE.md', 'eh:eh-docs-updater').allow, true);
  const other = w('docs/notes/decisions/other-run.md', 'eh:eh-docs-updater');
  assert.equal(other.allow, false);
  assert.match(other.reason, /another run/);
  setKey(root, 'guard_off', true);
  assert.equal(w('docs/notes/DECISIONS.md').allow, true, 'guard off lets everything through');
});

test('subagent check: a docs updater that changed the frozen DECISIONS.md or another run\'s decisions file is sent back', () => {
  const root = repo();
  const g = (...a) => execFileSync('git', a, { cwd: root });
  const arch = readFileSync(join(plugin, 'templates', 'ARCHITECTURE.md'), 'utf8').replace(/<!--[\s\S]*?-->/g, 'None.');
  const old = '# notes: decisions\n\n## D-001 — Floats for money\n- Date: 2026-01-01 · Ticket: none · Status: active\n- Decision: x\n- Why: y\n';
  mkdirSync(join(root, 'docs/notes'), { recursive: true });
  writeFileSync(join(root, 'docs/notes/ARCHITECTURE.md'), arch);
  writeFileSync(join(root, 'docs/notes/DECISIONS.md'), old);
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'docs');
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  for (const p of ['SETUP', 'GRILL', 'DRAFT', 'DESIGN_REVIEW', 'RESOLVE', 'APPROVAL', 'TESTS_FIRST', 'IMPLEMENT', 'GATE', 'CODE_REVIEW', 'DOCS_UPDATE']) transition(root, p, {}, config.limits);
  const check = () => spawnSync(process.execPath, [join(plugin, 'hooks', 'subagent-check.mjs')], { input: JSON.stringify({ cwd: root, agent_type: 'eh:eh-docs-updater', last_assistant_message: 'RESULT: done' }), encoding: 'utf8' });
  assert.equal(check().status, 0, check().stderr);
  writeFileSync(join(root, 'docs/notes/DECISIONS.md'), old.replace('Status: active', 'Status: superseded by r1/D-1'));
  let r = check();
  assert.equal(r.status, 2);
  assert.match(r.stderr, /docs\/notes\/DECISIONS\.md is frozen/);
  writeFileSync(join(root, 'docs/notes/DECISIONS.md'), old);
  mkdirSync(join(root, 'docs/notes/decisions'));
  writeFileSync(join(root, 'docs/notes/decisions/r1.md'), '# notes: decisions of r1\n\n## r1/D-1 — Cents for money\n- Date: 2026-12-01 · Ticket: none\n- Supersedes: D-001\n- Decision: x\n- Why: y\n');
  r = check();
  assert.equal(r.status, 0, r.stderr);
  writeFileSync(join(root, 'docs/notes/decisions/r0.md'), '# notes: decisions of r0\n\n## r0/D-1 — Other run\n- Date: 2026-11-01 · Ticket: none\n- Decision: x\n- Why: y\n');
  r = check();
  assert.equal(r.status, 2);
  assert.match(r.stderr, /docs\/notes\/decisions\/r0\.md is another run's module decisions file/);
});

test('guard: a harness script named by its Git Bash path (/c/...) is still the harness, its --reason is text', () => {
  const plug = 'C:\\Users\\dev\\.claude\\plugins\\eh';
  for (const cmd of ['node /c/Users/dev/.claude/plugins/eh/scripts/state.mjs get', 'node "/c/Users/dev/.claude/plugins/eh/scripts/state.mjs" override gate-fail --reason "then git reset"', 'node /cygdrive/c/Users/dev/.claude/plugins/eh/scripts/gate.mjs']) {
    assert.equal(runsPluginScript(cmd, plug), true, cmd);
  }
  assert.equal(runsPluginScript('node /d/Users/dev/.claude/plugins/eh/scripts/state.mjs get', plug), false, 'another drive');
});

test('guard: phase allowlists, agent allowlists, locked files, forbidden reads', () => {
  const root = repo();
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  const state = () => loadState(root);
  const run = (payload, lockedFiles = []) => decide({ root, config, state: state(), lockedFiles, payload: { cwd: root, ...payload } });
  const w = (file, agent) => run({ tool_name: 'Write', tool_input: { file_path: join(root, file) }, ...(agent ? { agent_type: agent } : {}) });

  assert.equal(w('src/renderer/notes/total.ts').allow, false, 'main may not write source in DOCS_CHECK');
  assert.equal(w('docs/notes/ARCHITECTURE.md').allow, true);
  for (const p of ['SETUP', 'GRILL']) transition(root, p, {}, config.limits);
  assert.equal(w('docs/notes/designs/r1-decisions.md').allow, true);
  assert.equal(w('docs/notes/designs/r1.md').allow, false, 'design not writable in GRILL');
  for (const p of ['DRAFT', 'DESIGN_REVIEW', 'RESOLVE', 'APPROVAL', 'TESTS_FIRST']) transition(root, p, {}, config.limits);
  assert.equal(w('src/renderer/notes/total.test.ts', 'eh:eh-test-writer').allow, true);
  assert.equal(w('src/main/x.ts', 'eh:eh-test-writer').allow, false, 'test writer stubs only in module source');
  transition(root, 'IMPLEMENT', {}, config.limits);
  assert.equal(w('src/main/x.ts', 'eh:eh-implementer').allow, true);
  assert.equal(w('src/renderer/notes/total.test.ts', 'eh:eh-implementer').allow, false, 'implementer never writes tests');
  assert.equal(w('docs/notes/ARCHITECTURE.md', 'eh:eh-implementer').allow, false);
  assert.equal(w('.eh/runs/r1/impl-notes-r1.md', 'eh:eh-implementer').allow, true);
  const locked = run({ tool_name: 'Edit', tool_input: { file_path: join(root, 'src/renderer/notes/__mocks__/api.ts') } }, ['src/renderer/notes/__mocks__/api.ts']);
  assert.equal(locked.allow, false);
  assert.match(locked.reason, /locked test file/);
  if (process.platform === 'win32' || process.platform === 'darwin') {
    const other = run({ tool_name: 'Edit', tool_input: { file_path: join(root, 'SRC/Renderer/notes/__mocks__/API.ts') } }, ['src/renderer/notes/__mocks__/api.ts']);
    assert.match(other.reason ?? '', /locked test file/, 'a case-insensitive disk: another spelling is the same locked file');
  }
  const read = (agent, file) => run({ tool_name: 'Read', tool_input: { file_path: join(root, file) }, agent_type: agent }).allow;
  assert.equal(read('eh:eh-implementer', 'docs/notes/designs/r1-decisions.md'), false);
  assert.equal(read('eh:eh-implementer', 'docs/notes/designs/r1.md'), true);
  assert.equal(read('eh:eh-codebase-details', '.eh/runs/r1/prompt.md'), false);
  assert.equal(read('eh:eh-docs-updater', 'docs/notes/designs/r1-decisions.md'), true);
  assert.equal(read('eh:eh-implementer', '.eh/runs/r1/design-r1.md'), false, 'implementer never sees design reviews');
  assert.equal(read('eh:eh-implementer', 'docs/notes/designs/r1-reviews.md'), false, 'nor the bundled reviews file');
  assert.equal(read('eh:eh-implementer', '.eh/runs/r1/code-r1.md'), true);
  assert.equal(read('general-purpose', 'docs/notes/designs/r1-decisions.md'), false, 'a nested non-eh subagent gets the strictest read set');
  const grep = (path) => run({ tool_name: 'Grep', tool_input: { pattern: 'x', ...(path ? { path } : {}) }, agent_type: 'eh:eh-implementer' });
  assert.equal(grep().allow, false, 'repo-wide Grep would read the decisions file');
  assert.match(grep().reason, /narrower path/);
  assert.equal(grep('docs/notes/ARCHITECTURE.md').allow, true);
  const g = (input, agent) => run({ tool_name: 'Grep', tool_input: { pattern: 'x', ...input }, ...(agent ? { agent_type: agent } : {}) });
  assert.match(g({ path: 'src' }).reason, /code graph/, 'Grep over code goes through the graph');
  assert.equal(g({ path: 'src/main/x.ts' }).allow, false);
  assert.equal(g({}).allow, false, 'repo root contains code');
  assert.equal(g({ path: 'src', glob: '*.{ts,tsx}' }).allow, false);
  assert.equal(g({ path: 'src', type: 'ts' }).allow, false);
  assert.equal(g({ path: 'src', glob: '!*.md' }).allow, false);
  assert.equal(g({ path: 'src', glob: '*.json' }).allow, true, 'non-code text under src is fine');
  assert.equal(g({ path: 'src', type: 'json' }).allow, true);
  assert.equal(g({ path: 'src/renderer/locales/en.json' }).allow, true);
  assert.equal(g({ path: 'docs' }).allow, true);
  assert.equal(g({ path: '.eh' }).allow, true);
  assert.equal(g({ path: 'src', glob: '*.json' }, 'eh:eh-codebase-details').allow, true);
  const sh = (command, tool = 'Bash') => run({ tool_name: tool, tool_input: { command } }).allow;
  assert.equal(sh('grep -rn foo src'), false);
  assert.equal(sh('cd src && rg foo'), false);
  assert.equal(sh('git grep foo'), false);
  assert.equal(sh('find src -name "*.ts" | xargs grep foo'), false);
  assert.equal(sh('Get-ChildItem -Recurse src | Select-String foo', 'PowerShell'), false);
  assert.equal(sh('Select-String -Path src/*.ts foo', 'PowerShell'), false);
  assert.equal(sh('git status --porcelain | grep "^??"'), true, 'filtering command output is fine');
  assert.equal(sh('node scripts/gate.mjs'), true);
  assert.equal(w('.eh/runs/r1/code-r1.md', 'eh:eh-code-reviewer').allow, true);
  assert.equal(w('docs/notes/designs/r1-reviews.md', 'eh:eh-code-reviewer').allow, false, 'the bundle is written by the script only');
  assert.equal(run({ tool_name: 'Write', tool_input: { file_path: join(tmpdir(), 'elsewhere.txt') } }).allow, true, 'outside the repo is not guarded');
  setKey(root, 'guard_off', true);
  assert.equal(w('src/renderer/notes/total.ts').allow, true, 'guard off lets everything through');
});

test('guard: the shell may not change locked tests or control files, nor read hidden files; harness control is main-session only', () => {
  const root = repo();
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  const lockedFiles = ['src/a.test.ts'];
  const sh = (command, agent, tool = 'Bash') => decide({ root, config, state: loadState(root), lockedFiles, payload: { cwd: root, tool_name: tool, tool_input: { command }, ...(agent ? { agent_type: agent } : {}) } });
  const ps = (command, agent) => sh(command, agent, 'PowerShell');
  const node = (script, args) => `node "${join(plugin, 'scripts', script)}" ${args}`;
  for (const p of ['SETUP', 'GRILL', 'DRAFT', 'DESIGN_REVIEW', 'RESOLVE', 'APPROVAL', 'TESTS_FIRST']) transition(root, p, {}, config.limits);
  assert.equal(sh("sed -i 's/it(/it.skip(/' src/a.test.ts", 'eh:eh-test-writer').allow, true, 'the test writer may change locked tests in TESTS_FIRST');
  transition(root, 'IMPLEMENT', {}, config.limits);

  const imp = 'eh:eh-implementer';
  // Locked tests: nobody changes them through the shell.
  for (const cmd of ['echo "it.skip()" > src/a.test.ts', "sed -i 's/it(/it.skip(/' src/a.test.ts", 'perl -pi -e s/a/b/ src/a.test.ts', 'cat x | tee ./src/a.test.ts', 'mv /tmp/x src/a.test.ts', 'rm -f src/a.test.ts', 'git checkout -- src/a.test.ts', 'git restore src/a.test.ts', 'truncate -s 0 src/a.test.ts', 'npx eslint --fix src/a.test.ts']) {
    assert.equal(sh(cmd, imp).allow, false, cmd);
  }
  assert.match(sh('echo x >> src/a.test.ts').reason, /src\/a.test.ts is a locked test file/, 'the main session too');
  // A write command counts only in the same pipeline segment as the path.
  for (const cmd of ['npx jest src/a.test.ts && sed -i s/a/b/ src/a.test.ts', 'npx jest src/a.test.ts; rm src/a.test.ts']) assert.equal(sh(cmd, imp).allow, false, cmd);
  for (const cmd of ['npx jest src/a.test.ts | tee out.txt', 'npx jest src/a.test.ts 2>&1 | tee /tmp/out.txt', 'npx jest src/a.test.ts && rm -rf coverage']) assert.equal(sh(cmd, imp).allow, true, cmd);
  assert.equal(sh('cat .eh/runs/r1/state.json | tee /tmp/state-copy.json').allow, true);
  assert.equal(sh('echo {} | tee .eh/runs/r1/state.json').allow, false);
  for (const cmd of ['Set-Content -Path src\\a.test.ts -Value x', '"x" | Out-File C:\\repo\\src\\a.test.ts', 'Remove-Item .\\src\\a.test.ts', 'del src\\a.test.ts', 'Move-Item x src/a.test.ts', 'echo x > src\\a.test.ts']) {
    assert.equal(ps(cmd, imp).allow, false, cmd);
  }
  // Control files: written only by the harness scripts.
  for (const cmd of ["echo '{}' > .eh/runs/r1/state.json", 'rm .eh/active', 'cp /tmp/x .eh/runs/r1/locks.json', 'echo {} > .eh/runs/r1/baseline.json']) {
    assert.match(sh(cmd).reason, /written only by the harness scripts/, cmd);
  }
  assert.equal(ps('Set-Content .eh\\runs\\r1\\gate-r1.json \'{"pass":true}\'').allow, false);
  // Harness commands that change the run: main session only.
  for (const cmd of [node('locks.mjs', 'lock'), node('locks.mjs', 'relock src/a.test.ts'), node('state.mjs', 'set guard_off true'), node('state.mjs', 'transition GATE'), node('state.mjs', 'override gate-fail "x"'), node('gate.mjs', ''), node('baseline.mjs', ''), node('worktree.mjs', 'create --branch b'), node('pr-fix.mjs', 'start 12')]) {
    assert.match(sh(cmd, imp).reason, /may not run harness commands/, cmd);
    assert.equal(sh(cmd).allow, true, `main session: ${cmd}`);
  }
  // The same commands in another spelling: the subcommand quoted, or after an option.
  for (const cmd of [node('state.mjs', '"set" guard_off true'), node('state.mjs', "'transition' GATE"), node('state.mjs', '"override" gate-fail x'), node('state.mjs', '--reason x transition GATE'),
    node('locks.mjs', '"relock" src/a.test.ts'), node('locks.mjs', "'lock'"), node('pr-fix.mjs', '"start" 12'), 'cd /p/scripts && node state.mjs "set" guard_off true']) {
    assert.match(sh(cmd, imp).reason ?? '', /may not run harness commands/, cmd);
    assert.equal(sh(cmd).allow, true, `main session: ${cmd}`);
  }
  assert.equal(ps('node C:\\p\\scripts\\state.mjs "set" guard_off true', imp).allow, false);
  // The read-only commands stay a subagent's, whatever words their arguments hold.
  for (const cmd of [node('state.mjs', 'get overrides'), node('state.mjs', 'paths'), node('state.mjs', 'get phase --note "set later"'), node('pr-fix.mjs', 'check replies'), `set -e; ${node('state.mjs', 'get phase')}`,
    `${node('state.mjs', 'get phase')} | tee lock`, 'npx jest src/lock.test.ts', 'node tools/mystate.mjs set x']) {
    assert.equal(sh(cmd, imp).allow, true, cmd);
  }
  // Reads: the same deny lists as the Read tool.
  assert.match(sh('cat .eh/runs/r1/prompt.md', 'eh:eh-code-reviewer').reason, /may not read .eh\/runs\/r1\/prompt.md/);
  assert.equal(sh('cat docs/notes/designs/r1-decisions.md', imp).allow, false);
  assert.equal(ps('Get-Content .eh\\runs\\r1\\design-r1.md', imp).allow, false);
  assert.equal(sh('cat .eh/runs/r1/impl-notes-r1.md', 'eh:eh-code-reviewer').allow, false);
  assert.equal(sh('cat .eh/runs/r1/prompt.md').allow, true, 'the main session reads everything');
  // Ordinary commands stay allowed.
  for (const [cmd, agent] of [['npx jest src/a.test.ts', imp], ['npx jest src/a.test.ts > out.txt', imp], ['git diff', imp], ['git status --porcelain', imp], ['cat src/a.test.ts', imp], ['rm -f src/a.test.tsx', imp], ['cat .eh/runs/r1/code-r1.md', imp], [node('check-docs.mjs', 'notes'), 'eh:eh-docs-updater'], [node('state.mjs', 'get phase'), imp], [node('locks.mjs', 'verify'), 'eh:eh-code-reviewer'], [node('check-review.mjs', '.eh/runs/r1/code-r1.md'), 'eh:eh-code-reviewer'], ['cat .eh/runs/r1/state.json', undefined]]) {
    assert.equal(sh(cmd, agent).allow, true, cmd);
  }
  assert.equal(ps('npx jest src\\a.test.ts', imp).allow, true);
});

test('guard: control files are read-only for every tool; run files other actors own are theirs', () => {
  const root = repo();
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  for (const p of ['SETUP', 'GRILL', 'DRAFT', 'DESIGN_REVIEW', 'RESOLVE', 'APPROVAL', 'TESTS_FIRST', 'IMPLEMENT', 'GATE']) transition(root, p, {}, config.limits);
  const run = (payload) => decide({ root, config, state: loadState(root), lockedFiles: [], payload: { cwd: root, ...payload } });
  const tool = (name, file, agent) => run({ tool_name: name, tool_input: { file_path: join(root, file) }, ...(agent ? { agent_type: agent } : {}) });
  const sh = (command, agent) => run({ tool_name: 'Bash', tool_input: { command }, ...(agent ? { agent_type: agent } : {}) });
  const control = ['.eh/active', ...['state', 'locks', 'baseline', 'baseline-typecheck', 'base-lint', 'gate-r1', 'gate-r12'].map((f) => `.eh/runs/r1/${f}.json`)];
  for (const f of control) {
    for (const agent of [undefined, 'general-purpose', 'eh:eh-implementer', 'eh:eh-codebase-details']) {
      for (const name of ['Write', 'Edit']) {
        const d = tool(name, f, agent);
        assert.equal(d.allow, false, `${name} ${f} by ${agent ?? 'main'}`);
        assert.match(d.reason, /written only by the harness scripts/);
      }
    }
  }
  assert.match(sh('echo {} > .eh/runs/r1/base-lint.json', 'eh:eh-implementer').reason, /base-lint.json is written only by the harness scripts/);
  // Files other actors own: not the main session's, nor an unknown subagent's, through any tool.
  for (const f of ['code-r1.md', 'checklist.md', 'red.md']) {
    for (const agent of [undefined, 'general-purpose']) {
      assert.equal(tool('Write', `.eh/runs/r1/${f}`, agent).allow, false, `Write ${f} by ${agent ?? 'main'}`);
      assert.equal(tool('Edit', `.eh/runs/r1/${f}`, agent).allow, false, `Edit ${f} by ${agent ?? 'main'}`);
    }
  }
  assert.match(tool('Edit', '.eh/runs/r1/code-r1.md').reason, /code reviewer's report: only eh:eh-code-reviewer writes it/);
  assert.equal(tool('Write', '.eh/runs/r1/code-r1.md', 'eh:eh-code-reviewer').allow, true, 'the reviewer writes its report');
  // The write tools follow the same owner rule as the shell: another eh agent whose allowlist is the run folder may not.
  for (const [f, owner] of [['code-r1.md', 'eh:eh-code-reviewer'], ['red.md', 'eh:eh-test-writer'], ['checklist.md', null]]) {
    for (const agent of ['eh:eh-impl-readiness', 'eh:eh-codebase-details', 'eh:eh-implementer', 'eh:eh-design-lens', 'eh:eh-code-reviewer', 'eh:eh-test-writer']) {
      if (agent === owner) continue;
      const d = tool('Write', `.eh/runs/r1/${f}`, agent);
      assert.equal(d.allow, false, `Write ${f} by ${agent}`);
      assert.match(d.reason, new RegExp(`${agent} may not write \\.eh/runs/r1/${f.replace('.', '\\.')}`));
    }
  }
  assert.match(tool('Write', '.eh/runs/r1/code-r1.md', 'eh:eh-impl-readiness').reason, /only eh:eh-code-reviewer writes it/);
  assert.equal(tool('Write', '.eh/runs/r1/design-r1.md', 'eh:eh-impl-readiness').allow, true, 'its own run-folder files stay writable');
  assert.equal(tool('Write', '.eh/runs/r1/design-r1.md').allow, true, 'the main session merges design findings');
  assert.equal(tool('Write', '.eh/runs/r1/triage.md').allow, true);
  // Through the shell, by owner, for every actor.
  for (const [f, owner] of [['code-r2.md', 'eh:eh-code-reviewer'], ['red.md', 'eh:eh-test-writer'], ['checklist.md', null]]) {
    for (const agent of [undefined, 'eh:eh-implementer', 'eh:eh-test-writer', 'eh:eh-code-reviewer', 'general-purpose']) {
      assert.equal(sh(`echo x > .eh/runs/r1/${f}`, agent).allow, agent === owner, `shell ${f} by ${agent ?? 'main'}`);
    }
  }
  assert.equal(run({ tool_name: 'PowerShell', tool_input: { command: 'Set-Content .eh\\runs\\r1\\red.md x' }, agent_type: 'eh:eh-implementer' }).allow, false);
  assert.equal(sh('cat .eh/runs/r1/code-r1.md', 'eh:eh-implementer').allow, true, 'reading stays allowed');
  assert.equal(sh(`node "${join(plugin, 'scripts', 'check-review.mjs')}" .eh/runs/r1/code-r1.md`).allow, true, 'the script rewrites the report');
});

test('guard: the harness files are read-only during a run, through every tool', () => {
  const root = repo();
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  for (const p of ['SETUP', 'GRILL', 'DRAFT', 'DESIGN_REVIEW', 'RESOLVE', 'APPROVAL', 'TESTS_FIRST', 'IMPLEMENT']) transition(root, p, {}, config.limits);
  const run = (payload, extra = {}) => decide({ root, config, state: loadState(root), lockedFiles: [], payload: { cwd: root, ...payload }, ...extra });
  const guardFile = join(plugin, 'scripts', 'guard.mjs');
  for (const agent of [undefined, 'eh:eh-implementer']) {
    const who = agent ? { agent_type: agent } : {};
    const w = run({ tool_name: 'Write', tool_input: { file_path: guardFile }, ...who });
    assert.equal(w.allow, false, `Write by ${agent ?? 'main'}`);
    assert.match(w.reason, /part of the EH harness/);
    assert.equal(run({ tool_name: 'Edit', tool_input: { file_path: join(plugin, 'hooks', 'path-guard.mjs') }, ...who }).allow, false);
    for (const cmd of [`echo x > ${guardFile}`, `echo x > "${guardFile}"`, `sed -i s/a/b/ ${guardFile.replace(/\//g, '\\')}`, `rm -rf ${plugin}`]) {
      assert.equal(run({ tool_name: 'Bash', tool_input: { command: cmd }, ...who }).allow, false, cmd);
    }
    assert.equal(run({ tool_name: 'Read', tool_input: { file_path: guardFile }, ...who }).allow, true, 'reading it is fine');
    assert.equal(run({ tool_name: 'Bash', tool_input: { command: `node "${join(plugin, 'scripts', 'state.mjs')}" get` }, ...who }).allow, true);
    assert.equal(run({ tool_name: 'Bash', tool_input: { command: `node ${join(plugin, 'scripts', 'gate.mjs')} 2>&1 | tee /tmp/gate.log` } }).allow, true);
  }
  // Windows: backslashes, PowerShell, and the plugin cache under the home folder.
  const win = 'C:\\Users\\dev\\.claude\\plugins\\cache\\electron-harness\\eh\\0.5.0';
  const ps = (command) => run({ tool_name: 'PowerShell', tool_input: { command }, agent_type: 'eh:eh-implementer' }, { pluginRoot: win }).allow;
  assert.equal(ps(`Set-Content -Path ${win}\\scripts\\guard.mjs -Value x`), false);
  assert.equal(ps(`Set-Content -Path C:/Users/dev/.claude/plugins/cache/electron-harness/eh/0.5.0/scripts/guard.mjs -Value x`), false);
  assert.equal(ps(`Set-Content -Path C:\\Users\\dev\\.claude\\plugins\\cache\\electron-harness\\eh\\0.5.0-old\\x.mjs -Value x`), true, 'a sibling folder is not the plugin');
  const home = join(homedir(), '.claude', 'plugins', 'cache', 'electron-harness', 'eh', '0.5.0');
  assert.equal(run({ tool_name: 'Bash', tool_input: { command: 'echo x > ~/.claude/plugins/cache/electron-harness/eh/0.5.0/scripts/guard.mjs' }, agent_type: 'eh:eh-implementer' }, { pluginRoot: home }).allow, false);
  assert.equal(run({ tool_name: 'PowerShell', tool_input: { command: 'Remove-Item "$HOME\\.claude\\plugins\\cache\\electron-harness\\eh\\0.5.0\\hooks\\path-guard.mjs"' }, agent_type: 'eh:eh-implementer' }, { pluginRoot: home }).allow, false);
  setKey(root, 'guard_off', true);
  assert.equal(run({ tool_name: 'Write', tool_input: { file_path: guardFile } }).allow, true, 'no run guard, no check');
});

// Ordinary commands of a run: the harness scripts the phase files call (reason and override texts with words a shell rule
// might misread), read-only git, and the unit and lint commands of the config template. No shell rule may deny them.
const scriptCall = (dir, script, args) => `node "${join(dir, 'scripts', script)}" ${args}`;
const ordinaryCommands = (dir) => [
  scriptCall(dir, 'state.mjs', 'get'), scriptCall(dir, 'state.mjs', 'paths'), scriptCall(dir, 'state.mjs', 'get phase'),
  scriptCall(dir, 'state.mjs', 'transition SETUP --reason "docs ok, patch needed later"'),
  scriptCall(dir, 'state.mjs', 'transition IMPLEMENT --reason "tests red and locked; rm, cp, mv, del and tee come later"'),
  scriptCall(dir, 'state.mjs', 'transition IMPLEMENT --reason "tests locked; user will git commit"'),
  scriptCall(dir, 'state.mjs', 'transition DRAFT --reason "change requested: git push the branch, then git checkout staging"'),
  scriptCall(dir, 'state.mjs', 'override gate-fail "rm the old mock later"'),
  scriptCall(dir, 'state.mjs', "override review-findings \"user: patch it in a follow-up; don't git reset\""),
  scriptCall(dir, 'state.mjs', 'set modules \'{"primary":"notes","others":[],"new":[]}\''),
  scriptCall(dir, 'locks.mjs', 'lock'), scriptCall(dir, 'locks.mjs', 'verify'), scriptCall(dir, 'locks.mjs', 'relock src/renderer/notes/total.test.ts'),
  scriptCall(dir, 'gate.mjs', ''), `${scriptCall(dir, 'gate.mjs', '')} | tee gate.log`, `${scriptCall(dir, 'gate.mjs', '')} 2>&1 | tee /tmp/gate.log`,
  scriptCall(dir, 'baseline.mjs', ''), scriptCall(dir, 'baseline.mjs', 'typecheck --detach'),
  scriptCall(dir, 'check-design.mjs', ''), scriptCall(dir, 'check-design.mjs', '--decisions --final'), scriptCall(dir, 'check-design.mjs', '--small'),
  scriptCall(dir, 'check-review.mjs', '.eh/runs/r1/code-r1.md'), scriptCall(dir, 'check-review.mjs', '--bundle'), scriptCall(dir, 'check-docs.mjs', 'notes'),
  scriptCall(dir, 'make-checklist.mjs', ''), scriptCall(dir, 'pr-summary.mjs', ''),
  'git status', 'git status --porcelain', 'git diff', 'git diff --stat HEAD', 'git add src/renderer/notes/total.ts', 'git log --oneline -5',
  ...['typecheck', 'lint'].map((k) => config.commands[k]), ...['unit_files', 'unit_related', 'lint_files'].map((k) => config.commands[k].replace('{files}', '"src/renderer/notes/total.ts"')),
];

test('guard: harness commands are not writes to the harness; writing into it still is', () => {
  const root = repo();
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  for (const p of ['SETUP', 'GRILL', 'DRAFT', 'DESIGN_REVIEW', 'RESOLVE', 'APPROVAL', 'TESTS_FIRST', 'IMPLEMENT']) transition(root, p, {}, config.limits);
  const run = (command, agent, extra = {}, tool = 'Bash') => decide({ root, config, state: loadState(root), lockedFiles: [], payload: { cwd: root, tool_name: tool, tool_input: { command }, ...(agent ? { agent_type: agent } : {}) }, ...extra });
  for (const cmd of ordinaryCommands(plugin)) assert.equal(run(cmd).allow, true, `main session: ${cmd}`);
  for (const cmd of [scriptCall(plugin, 'state.mjs', 'get'), `node ${join(plugin, 'scripts', 'locks.mjs')} verify`, scriptCall(plugin, 'check-docs.mjs', 'notes')]) assert.equal(run(cmd, 'eh:eh-implementer').allow, true, cmd);
  const guardFile = join(plugin, 'scripts', 'guard.mjs');
  for (const cmd of [`${scriptCall(plugin, 'state.mjs', 'get')} > ${guardFile}`, `node ${join(plugin, 'scripts', 'state.mjs')} get >> "${guardFile}"`, `rm ${guardFile}`,
    `${scriptCall(plugin, 'state.mjs', 'get')} && rm ${guardFile}`, `${scriptCall(plugin, 'state.mjs', 'get')}; sed -i s/a/b/ ${guardFile}`,
    `${scriptCall(plugin, 'state.mjs', 'get')} $(rm -rf ${plugin})`, `node ${plugin}/../x.mjs rm ${guardFile}`]) {
    const d = run(cmd);
    assert.equal(d.allow, false, cmd);
    assert.match(d.reason, /part of the EH harness/, cmd);
  }
  const copy = run(`cp ${join(plugin, 'templates', 'ARCHITECTURE.md')} docs/notes/ARCHITECTURE.md`);
  assert.equal(copy.allow, false, 'the plugin is only the source, but cp is still a write the guard cannot tell apart');
  assert.match(copy.reason, /To copy a template, read it with the Read tool and write the copy with the Write tool\.$/);
  // Windows: backslashes, quotes, PowerShell, the home-folder forms.
  const win = 'C:\\Users\\dev\\.claude\\plugins\\cache\\electron-harness\\eh\\0.5.0';
  const ps = (command) => run(command, undefined, { pluginRoot: win }, 'PowerShell');
  assert.equal(ps(`node "${win}\\scripts\\state.mjs" transition SETUP --reason "docs ok, del the old file later"`).allow, true);
  assert.equal(ps(`& node.exe ${win}\\scripts\\state.mjs override gate-fail "Remove-Item the mock later"`).allow, true);
  assert.equal(ps(`node C:/Users/dev/.claude/plugins/cache/electron-harness/eh/0.5.0/scripts/gate.mjs | Tee-Object gate.log`).allow, true);
  assert.equal(ps(`Remove-Item ${win}\\scripts\\guard.mjs`).allow, false);
  assert.equal(ps(`node ${win}\\scripts\\state.mjs get > ${win}\\scripts\\guard.mjs`).allow, false);
  const home = join(homedir(), '.claude', 'plugins', 'cache', 'electron-harness', 'eh', '0.5.0');
  for (const form of ['~', '$HOME']) assert.equal(run(`node ${form}/.claude/plugins/cache/electron-harness/eh/0.5.0/scripts/state.mjs transition GATE --reason "rm later"`, undefined, { pluginRoot: home }).allow, true, form);
  assert.equal(run('node $env:USERPROFILE\\.claude\\plugins\\cache\\electron-harness\\eh\\0.5.0\\scripts\\state.mjs transition GATE --reason "mv later"', undefined, { pluginRoot: home }, 'PowerShell').allow, true);
  assert.equal(run('Remove-Item $env:USERPROFILE\\.claude\\plugins\\cache\\electron-harness\\eh\\0.5.0\\scripts\\guard.mjs', undefined, { pluginRoot: home }, 'PowerShell').allow, false);
  assert.equal(run('node %USERPROFILE%\\.claude\\plugins\\cache\\electron-harness\\eh\\0.5.0\\scripts\\state.mjs transition GATE --reason "copy-item later; del x"', undefined, { pluginRoot: home }).allow, true);
  assert.equal(run('rm ~/.claude/plugins/cache/electron-harness/eh/0.5.0/scripts/guard.mjs', undefined, { pluginRoot: home }).allow, false);
});

test('guard: with the plugin inside the repo (the harness developed with itself), the allowlists decide', () => {
  const root = repo();
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  mkdirSync(join(root, 'scripts'), { recursive: true });
  const run = (payload, pluginRoot = root) => decide({ root, config, state: loadState(root), lockedFiles: [], payload: { cwd: root, ...payload }, pluginRoot });
  const w = (file, agent, pluginRoot) => run({ tool_name: 'Write', tool_input: { file_path: join(root, file) }, ...(agent ? { agent_type: agent } : {}) }, pluginRoot);
  const sh = (command, agent) => run({ tool_name: 'Bash', tool_input: { command }, ...(agent ? { agent_type: agent } : {}) });
  assert.equal(w('.eh/runs/r1/prompt.md').allow, true, 'the main session writes its run folder');
  const src = w('src/renderer/notes/total.ts');
  assert.equal(src.allow, false);
  assert.match(src.reason, /may not write src\/renderer\/notes\/total.ts during DOCS_CHECK/, 'the phase allowlist decides, not the plugin rule');
  assert.equal(w('.eh/runs/r1/state.json').allow, false, 'control files stay closed');
  assert.equal(sh(`echo x > ${join(root, '.eh', 'runs', 'r1', 'notes.md')}`).allow, true);
  assert.equal(sh(`node ${join(root, 'scripts', 'state.mjs')} get > ${join(root, '.eh', 'runs', 'r1', 'state-copy.txt')}`).allow, true);
  for (const p of ['SETUP', 'GRILL', 'DRAFT', 'DESIGN_REVIEW', 'RESOLVE', 'APPROVAL', 'TESTS_FIRST', 'IMPLEMENT']) transition(root, p, {}, config.limits);
  assert.equal(w('scripts/guard.mjs', 'eh:eh-implementer').allow, true, 'the implementer changes the harness code it is building');
  assert.equal(sh('sed -i s/a/b/ scripts/guard.mjs', 'eh:eh-implementer').allow, true);
  // A plugin outside the repo keeps the rule.
  const outside = join(tmpdir(), 'elsewhere-plugin');
  const d = run({ tool_name: 'Write', tool_input: { file_path: join(outside, 'scripts', 'guard.mjs') }, agent_type: 'eh:eh-implementer' }, outside);
  assert.match(d.reason ?? '', /part of the EH harness/);
});

test('guard: nobody commits, pushes, merges, resets or changes branches during a run', () => {
  const root = repo();
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  for (const p of ['SETUP', 'GRILL', 'DRAFT', 'DESIGN_REVIEW', 'RESOLVE', 'APPROVAL', 'TESTS_FIRST', 'IMPLEMENT']) transition(root, p, {}, config.limits);
  const sh = (command, agent, tool = 'Bash') => decide({ root, config, state: loadState(root), lockedFiles: [], payload: { cwd: root, tool_name: tool, tool_input: { command }, ...(agent ? { agent_type: agent } : {}) } });
  const denied = ['git commit -am wip', 'git push origin HEAD', 'git merge main', 'git rebase main', 'git cherry-pick abc', 'git revert HEAD', 'git reset --hard HEAD~1', 'git clean -fd', 'git am x.patch', 'git switch main',
    'git checkout -b sneaky', 'git checkout -B sneaky', 'git branch sneaky', 'git branch -d old', 'git branch -D old', 'git branch -m a b', 'git branch -M b', 'git branch -c a b', 'git branch -C a b',
    'git tag v1', 'git tag -a v1 -m x', 'git worktree add ../x', 'git worktree remove ../x', 'git worktree move a b', 'git stash', 'git stash pop', 'git update-ref refs/heads/x HEAD', 'git filter-branch --all',
    'gh pr create --fill', 'gh pr merge 12 --squash', 'gh pr close 1', 'gh pr reopen 1', 'gh pr ready 1', 'gh pr review 1 --approve', 'gh pr comment 1 -b x', 'gh pr edit 1',
    'gh release create v1', 'gh release delete v1', 'gh release edit v1', 'gh release upload v1 a.zip', 'gh issue create', 'gh issue close 1', 'gh issue comment 1', 'gh issue edit 1',
    'gh repo delete o/r', 'gh repo rename x', 'gh repo edit', 'gh repo archive',
    'git -c user.name=x -c user.email=y commit -m z', 'git -C ../other push', 'npx jest && git push', 'echo ok && git push'];
  for (const cmd of denied) {
    for (const agent of [undefined, 'eh:eh-implementer']) assert.equal(sh(cmd, agent).allow, false, `${cmd} by ${agent ?? 'main'}`);
  }
  assert.equal(sh('git.exe push', 'eh:eh-implementer', 'PowerShell').allow, false);
  assert.equal(sh('git -C C:\\repo commit -m x', undefined, 'PowerShell').allow, false);
  assert.equal(sh('git push origin HEAD').reason, 'EH guard: main session may not run "git push origin HEAD". The harness never commits, pushes, merges, resets or changes branches. The user does that, in their own terminal.');
  assert.match(sh('cd x && git -c core.editor=true commit -m wip; echo ok', 'eh:eh-implementer').reason, /eh:eh-implementer may not run "git -c core.editor=true commit -m wip"/);
  const allowed = ['git status', 'git diff', 'git log --oneline', 'git show HEAD', 'git rev-parse HEAD', 'git ls-files -co --exclude-standard', 'git add src/a.ts', 'git fetch origin', 'git symbolic-ref --short refs/remotes/origin/HEAD', 'git check-ignore -q .eh/x',
    'git checkout -- src/renderer/notes/total.ts', 'git restore src/renderer/notes/total.ts', 'gh pr view 12', 'gh pr diff 12', 'gh pr list', 'gh pr checks 12', 'gh api repos/o/r/pulls/12/comments',
    'git branch', 'git branch --show-current', 'git branch -a', 'git branch -v', 'git branch -vv', 'git branch --list', 'git branch -r', 'git branch --contains abc123', 'git branch -a 2>&1 | head',
    'git tag', 'git tag -l', 'git tag --list "v*"', 'git stash list', 'git stash show', 'git worktree list', 'git -C ../x status', 'git config user.name',
    'git log --grep=push', 'git diff -- src/reset.ts', 'npx jest src/merge.test.ts', 'cat .git/hooks/pre-push'];
  for (const cmd of allowed) {
    for (const agent of [undefined, 'eh:eh-implementer']) assert.equal(sh(cmd, agent).allow, true, `${cmd} by ${agent ?? 'main'}`);
  }
  // Text is not a command: an echo, or the arguments of a harness script.
  for (const cmd of ['echo "then git push"', 'echo "Suggested commit: git commit -m \'test(notes): round totals\'"', 'printf "git push origin HEAD\\n"', 'Write-Output "run git reset --hard yourself"', 'Write-Host \'gh pr merge 12\'',
    `node ${join(plugin, 'scripts', 'check-docs.mjs')} notes "git push"`]) {
    for (const agent of [undefined, 'eh:eh-implementer']) assert.equal(sh(cmd, agent).allow, true, `${cmd} by ${agent ?? 'main'}`);
  }
  for (const cmd of [`node "${join(plugin, 'scripts', 'state.mjs')}" transition IMPLEMENT --reason "tests locked; user will git commit"`, `node ${join(plugin, 'scripts', 'state.mjs')} override review-findings "user: gh pr merge after review; git push later"`]) {
    assert.equal(sh(cmd).allow, true, cmd);
  }
  for (const cmd of ['echo ok && git push', 'echo ok; git commit -am x', 'echo $(git push)', 'echo `git push`', 'cat x | git am', `node "${join(plugin, 'scripts', 'state.mjs')}" get && git push`, `node ${join(plugin, '..', 'evil.mjs')} && git commit -m x`]) {
    assert.equal(sh(cmd).allow, false, cmd);
  }
  // git pull, git checkout <branch>, gh pr checkout, gh api writes.
  for (const cmd of ['git pull', 'git pull --rebase origin main', 'git checkout staging', 'git checkout -b x', 'git checkout src/a.ts', 'git checkout HEAD~1', 'git checkout', 'gh pr checkout 12', 'gh.exe pr checkout 12',
    'gh api -X POST repos/o/r/issues -f title=x', 'gh api --method PATCH repos/o/r/pulls/1', 'gh api -XDELETE repos/o/r/git/refs/heads/x', 'gh api --method=put repos/o/r/x', 'gh api -X post repos/o/r/x',
    'gh api repos/o/r/pulls/12/comments -f body=x', 'gh api repos/o/r/issues -F title=@t.txt', 'gh api repos/o/r/x --field a=b', 'gh api repos/o/r/x --raw-field a=b', 'gh api repos/o/r/x --input body.json', 'gh api repos/o/r/x -fbody=x',
    "gh api graphql -f query='mutation { addComment(input: {subjectId: \"x\", body: \"y\"}) { clientMutationId } }'", "gh api graphql -f query='\n  mutation {\n    resolveReviewThread(input: {threadId: \"T\"}) { thread { id } }\n  }'"]) {
    for (const agent of [undefined, 'eh:eh-implementer']) assert.equal(sh(cmd, agent).allow, false, `${cmd} by ${agent ?? 'main'}`);
  }
  assert.match(sh('git checkout staging').reason, /may not run "git checkout staging"\. .* To restore a file use "git checkout -- <file>" or "git restore <file>"\.$/);
  assert.doesNotMatch(sh('git push').reason, /To restore a file/);
  for (const cmd of ['git checkout -- src/a.ts', 'git checkout HEAD -- src/a.ts', 'git checkout abc123 -- src/a.ts src/b.ts', 'git restore src/a.ts', 'git fetch origin', 'git log --grep=pull',
    'gh api repos/o/r/pulls/12/comments', 'gh api repos/o/r/pulls/12/comments --paginate', 'gh api -X GET search/issues -f q=repo:o/r', 'gh api --method GET repos/o/r/pulls -F per_page=100',
    "gh api graphql -f query='query { repository(owner: \"o\", name: \"r\") { pullRequest(number: 1) { id } } }'", "gh api graphql -F owner=o -f query='query($owner: String!) { repositoryOwner(login: $owner) { id } }'",
    'gh api repos/o/r/pulls --jq \'.[] | .title\'']) {
    for (const agent of [undefined, 'eh:eh-implementer']) assert.equal(sh(cmd, agent).allow, true, `${cmd} by ${agent ?? 'main'}`);
  }
  for (const cmd of ordinaryCommands(plugin)) assert.equal(sh(cmd).allow, true, `main session: ${cmd}`);
  setKey(root, 'guard_off', true);
  assert.equal(sh('git commit -am wip').allow, true, 'guard off: the user is fixing by hand');
});

test('guard: a command after a single & or inside a process substitution is not text', () => {
  const root = repo();
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  for (const p of ['SETUP', 'GRILL', 'DRAFT', 'DESIGN_REVIEW', 'RESOLVE', 'APPROVAL', 'TESTS_FIRST', 'IMPLEMENT']) transition(root, p, {}, config.limits);
  const sh = (command, agent, tool = 'Bash') => decide({ root, config, state: loadState(root), lockedFiles: [], payload: { cwd: root, tool_name: tool, tool_input: { command }, ...(agent ? { agent_type: agent } : {}) } });
  const get = scriptCall(plugin, 'state.mjs', 'get');
  const guardFile = join(plugin, 'scripts', 'guard.mjs');
  assert.deepEqual(segments('a & b && c | d || e; f 2>&1 &> g "h & i"'), ['a ', ' b ', ' c ', ' d ', ' e', ' f 2>&1 &> g "h & i"']);
  // The exempt segment ends at the &: what follows is a command of its own.
  for (const cmd of [`${get} & git push`, 'echo ok & git push', 'echo ok &git commit -am x', `${get} &\ngit reset --hard`, `echo ok & gh pr merge 12`]) {
    for (const agent of [undefined, 'eh:eh-implementer']) assert.match(sh(cmd, agent).reason ?? '', /may not run "g(?:it|h) /, `${cmd} by ${agent ?? 'main'}`);
  }
  for (const cmd of [`${get} & rm ${guardFile}`, `${get} <(rm ${guardFile})`, `${get} > >(tee ${guardFile})`]) {
    assert.match(sh(cmd).reason ?? '', /part of the EH harness/, cmd);
  }
  assert.equal(sh('echo <(git push)').allow, false);
  // Redirections and quoted text keep their &.
  for (const cmd of [`${get} 2>&1`, `${get} 2>&1 | tee /tmp/state.log`, `${get} &> /tmp/state.log`, 'echo "build & test, then git push"', 'git status 2>&1', 'npx jest src/a.test.ts >/tmp/out.log 2>&1 &',
    scriptCall(plugin, 'state.mjs', 'transition IMPLEMENT --reason "lint & typecheck clean; rm and git commit come later"')]) {
    assert.equal(sh(cmd).allow, true, cmd);
  }
  assert.equal(sh(`& node.exe ${join(plugin, 'scripts', 'state.mjs')} override gate-fail "Remove-Item the mock later; git push"`, undefined, 'PowerShell').allow, true, 'the PowerShell call operator');
});

test('state: type never changes, base_commit is fixed once the baseline exists, guard toggles are logged', () => {
  const root = repo();
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  assert.throws(() => setKey(root, 'type', 'pr-fix'), /type is changed only by init/);
  setKey(root, 'base_commit', 'abc');
  writeFileSync(join(root, '.eh/runs/r1/baseline.json'), '{}');
  assert.throws(() => setKey(root, 'base_commit', 'def'), /base_commit is fixed once baseline.json exists/);
  assert.equal(loadState(root).base_commit, 'abc');
  setKey(root, 'guard_off', true);
  setKey(root, 'guard_off', true);
  setKey(root, 'guard_off', false);
  assert.deepEqual(loadState(root).overrides.map((o) => [o.kind, o.phase, o.reason]), [['guard-off', 'DOCS_CHECK', 'set by state.mjs set'], ['guard-on', 'DOCS_CHECK', 'set by state.mjs set']]);
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  assert.match(buildPr(root, config, loadState(root)), /## Overrides\n- guard-off round 0: set by state.mjs set\n- guard-on round 0/);
});

test('locks: locking again keeps the first lock time and logs the re-lock; pr.md shows locks and the gate result', () => {
  const root = repo();
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  const pr = () => buildPr(root, config, loadState(root));
  assert.match(pr(), /## Gate\nNo gate run\.\n\n## Test locks\nNothing locked\./);
  writeFileSync(join(root, 'src/renderer/notes/total.test.ts'), 'test("AC-1", () => {});\n');
  lock(root, config, loadState(root));
  const first = readLocks(root, config, loadState(root)).at;
  assert.match(pr(), /## Test locks\nFirst locked .*\.\nLocked once, never re-locked\./);
  writeFileSync(join(root, 'src/renderer/notes/total.test.ts'), 'test("AC-1 changed", () => {});\n');
  lock(root, config, loadState(root));
  relock(root, config, loadState(root), ['src/renderer/notes/__mocks__/api.ts']);
  const locks = readLocks(root, config, loadState(root));
  assert.equal(locks.at, first, 'the first lock time stays');
  assert.deepEqual(locks.relocked.map((r) => r.files), [['src/renderer/notes/total.test.ts'], ['src/renderer/notes/__mocks__/api.ts']]);
  assert.match(pr(), new RegExp(`First locked ${first}\\.\\n- Re-locked .*: src/renderer/notes/total.test.ts\\n- Re-locked .*: src/renderer/notes/__mocks__/api.ts`));
  writeFileSync(join(root, '.eh/runs/r1/gate-r1.json'), JSON.stringify({ round: 1, pass: false, checks: { locks: 'ok', lint: 'ok', typecheck: 'fail', unit: 'ok' }, new_failures: [{ check: 'typecheck', fp: 'x' }], flaky: [] }));
  assert.match(pr(), /## Gate\nRound 1: FAIL \(locks ok, lint ok, typecheck fail, unit ok\), 1 new failure\(s\)\./);
  writeFileSync(join(root, '.eh/runs/r1/gate-r2.json'), JSON.stringify({ round: 2, pass: true, checks: { locks: 'ok', lint: 'skipped', typecheck: 'ok', unit: 'ok' }, new_failures: [], flaky: [] }));
  assert.match(pr(), /## Gate\nRound 2: PASS \(locks ok, lint skipped, typecheck ok, unit ok\)\./);
  // Round order is numeric: r10 comes after r2.
  writeFileSync(join(root, '.eh/runs/r1/gate-r2.json'), JSON.stringify({ round: 2, pass: false, checks: { unit: 'fail' }, new_failures: [{ check: 'unit', fp: 'x' }], flaky: [] }));
  writeFileSync(join(root, '.eh/runs/r1/gate-r10.json'), JSON.stringify({ round: 10, pass: true, checks: { unit: 'ok' }, new_failures: [], flaky: [] }));
  assert.match(pr(), /## Gate\nRound 10: PASS \(unit ok\)\./);
});

// What the orchestrator runs: the evidence check, then the state machine.
const go = (root, to, opts = {}) => {
  assert.deepEqual(evidenceProblems(root, config, loadState(root), to), [], `${loadState(root).phase} -> ${to}`);
  return transition(root, to, opts, config.limits);
};
const codeReport = (n, rows = '') => `---\nkind: code\nround: ${n}\nverdict: ${rows ? 'changes-required' : 'approve'}\n---\n# Code review r${n}: r1\n\n| ID | Severity | Location | Reference | Finding | Required change | Resolution |\n|----|----|----|----|----|----|----|\n${rows}`;

test('evidence: each transition the phase files take passes with its evidence; missing evidence is named', () => {
  const root = repo();
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  const run = join(root, '.eh/runs/r1');
  const designs = join(root, 'docs/notes/designs');
  mkdirSync(designs, { recursive: true });
  const problems = (to) => evidenceProblems(root, config, loadState(root), to).join('\n');
  go(root, 'SETUP');
  go(root, 'GRILL');
  assert.match(problems('DRAFT'), /no decisions file/);
  writeFileSync(join(designs, 'r1-decisions.md'), goodDecisions(false));
  assert.match(problems('DRAFT'), /fails the final check: Summary is empty\. Run check-design.mjs --decisions --final/);
  writeFileSync(join(designs, 'r1-decisions.md'), goodDecisions(true));
  go(root, 'DRAFT');
  go(root, 'DESIGN_REVIEW');
  assert.match(problems('RESOLVE'), /no design-r1.md/);
  const review = (resolution) => `---\nkind: design\nround: 1\nverdict: findings\n---\n| ID | Severity | Location | Reference | Finding | Required change | Resolution |\n|----|----|----|----|----|----|----|\n| DF-1 | major | Test plan | AC-1 | x | y | ${resolution} |\n`;
  writeFileSync(join(run, 'design-r1.md'), review('').replace('| AC-1 |', '| none |'));
  assert.match(problems('RESOLVE'), /design-r1.md: DF-1: Reference must be/);
  writeFileSync(join(run, 'design-r1.md'), review(''));
  go(root, 'RESOLVE');
  assert.match(problems('APPROVAL'), /1 finding\(s\) without a Resolution/);
  writeFileSync(join(run, 'design-r1.md'), review('accepted'));
  go(root, 'APPROVAL');
  writeFileSync(join(designs, 'r1.md'), design());
  assert.match(problems('TESTS_FIRST'), /not approved \(front matter status: draft\)/);
  writeFileSync(join(designs, 'r1.md'), design().replace('status: draft', 'status: approved'));
  // An amended design goes back through APPROVAL and must be approved again.
  go(root, 'DRAFT');
  writeFileSync(join(designs, 'r1.md'), design().replace('status: draft', 'status: amended'));
  go(root, 'APPROVAL');
  assert.match(problems('TESTS_FIRST'), /status: amended/);
  writeFileSync(join(designs, 'r1.md'), design().replace('status: draft', 'status: approved'));
  go(root, 'TESTS_FIRST');
  assert.deepEqual(problems('IMPLEMENT').split('\n'), ['no baseline.json in the run folder: run baseline.mjs', 'no locks.json in the run folder: run locks.mjs lock (locks.mjs lock --no-tests when every AC is manual)']);
  writeFileSync(join(run, 'baseline.json'), '{}');
  lock(root, config, loadState(root), { noTests: true });
  go(root, 'IMPLEMENT');
  logOverride(root, 'gate-fail', 'accepted in round 1');
  // Test dispute: back to TESTS_FIRST and on to IMPLEMENT round 2 with the same evidence.
  go(root, 'TESTS_FIRST');
  go(root, 'IMPLEMENT');
  go(root, 'GATE');
  assert.match(problems('CODE_REVIEW'), /no gate-r2.json for implement round 2: run gate.mjs/, 'an override from round 1 does not count in round 2');
  writeFileSync(join(run, 'gate-r2.json'), JSON.stringify({ round: 2, pass: false, new_failures: [{ check: 'lint', fp: 'x' }] }));
  assert.match(problems('CODE_REVIEW'), /gate-r2.json failed with 1 new failure\(s\).*override gate-fail/);
  logOverride(root, 'gate-fail', 'user: known lint debt');
  go(root, 'CODE_REVIEW');
  assert.match(problems('DOCS_UPDATE'), /no code-r2.md for implement round 2/);
  writeFileSync(join(run, 'code-r2.md'), codeReport(2, '| CF-2-1 | blocker | src/a.ts | AC-1 | x | y | |\n'));
  assert.match(problems('DOCS_UPDATE'), /code-r2.md: CF-2-1: Location needs file:line/);
  writeFileSync(join(run, 'code-r2.md'), codeReport(2, '| CF-2-1 | major | src/a.ts:3 | AC-1 | x | y | |\n'));
  assert.match(problems('DOCS_UPDATE'), /0 blocker and 1 major finding\(s\).*override review-findings/);
  assert.deepEqual(evidenceProblems(root, config, loadState(root), 'IMPLEMENT'), [], 'going back to fix needs no evidence');
  logOverride(root, 'review-findings', 'user: accept with known issues');
  go(root, 'DOCS_UPDATE');
  go(root, 'FINISH');
  go(root, 'DONE');

  // A small run skips design review; aborting never needs evidence.
  const r2 = repo();
  initRun(r2, { id: 'r2', type: 'fix', title: 't' });
  for (const p of ['SETUP', 'GRILL']) go(r2, p);
  assert.match(evidenceProblems(r2, config, loadState(r2), 'DRAFT').join(), /decisions file/);
  assert.deepEqual(evidenceProblems(r2, config, loadState(r2), 'ABORTED'), []);
  setKey(r2, 'modules', { primary: 'notes', others: [], new: [] });
  mkdirSync(join(r2, 'docs/notes/designs'), { recursive: true });
  writeFileSync(join(r2, 'docs/notes/designs/r2-decisions.md'), goodDecisions(true));
  go(r2, 'DRAFT');
  go(r2, 'APPROVAL', { small: true });
});

test('evidence: a passing gate counts only for the code it checked', () => {
  const root = repo();
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  for (const p of ['SETUP', 'GRILL', 'DRAFT', 'DESIGN_REVIEW', 'RESOLVE', 'APPROVAL', 'TESTS_FIRST', 'IMPLEMENT', 'GATE']) transition(root, p, {}, config.limits);
  const run = join(root, '.eh/runs/r1');
  const problems = (to) => evidenceProblems(root, config, loadState(root), to);
  writeFileSync(join(root, 'src/renderer/notes/total.ts'), 'export const total = 2;\n');
  writeFileSync(join(run, 'gate-r1.json'), JSON.stringify({ round: 1, pass: true, new_failures: [], tree: worktreeTree(root) }));
  assert.deepEqual(problems('CODE_REVIEW'), []);
  writeFileSync(join(root, 'notes.txt'), 'scratch\n');
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(join(root, 'docs/x.md'), 'x\n');
  assert.deepEqual(problems('CODE_REVIEW'), [], 'docs and other files never count');
  writeFileSync(join(root, 'src/renderer/notes/total.ts'), 'export const total = 3;\n');
  assert.deepEqual(problems('CODE_REVIEW'), ['the working tree changed since gate-r1.json (src/renderer/notes/total.ts): run gate.mjs again']);
  writeFileSync(join(root, 'src/renderer/notes/total.ts'), 'export const total = 2;\n');
  transition(root, 'CODE_REVIEW', {}, config.limits);
  writeFileSync(join(run, 'code-r1.md'), codeReport(1));
  assert.deepEqual(problems('DOCS_UPDATE'), []);
  writeFileSync(join(root, 'src/renderer/notes/new.test.ts'), 'test("x", () => {});\n');
  writeFileSync(join(root, 'src/renderer/notes/total.ts'), 'export const total = 4;\n');
  assert.deepEqual(problems('DOCS_UPDATE'), ['the working tree changed since gate-r1.json (src/renderer/notes/new.test.ts, src/renderer/notes/total.ts): go back to IMPLEMENT so the change is gated and reviewed again']);
  logOverride(root, 'review-findings', 'user: accept as-is');
  assert.deepEqual(problems('DOCS_UPDATE'), [], 'the user\'s acceptance stands');
  // The acceptance lets the run continue; pr.md still tells the reviewer that code changed after the gate.
  assert.match(buildPr(root, config, loadState(root)), /## Gate\nRound 1: PASS \(\)\.\n\*\*Changed after this gate result, so neither gated nor reviewed:\*\* src\/renderer\/notes\/new\.test\.ts, src\/renderer\/notes\/total\.ts\. Run the gate again/);
  writeFileSync(join(root, 'src/renderer/notes/total.ts'), 'export const total = 2;\n');
  rmSync(join(root, 'src/renderer/notes/new.test.ts'));
  assert.match(buildPr(root, config, loadState(root)), /## Gate\nRound 1: PASS \(\)\.\n\n## Test locks/, 'no line when the tree is the one the gate checked');
  // A gate without a tree keeps the old behaviour.
  writeFileSync(join(run, 'gate-r1.json'), JSON.stringify({ round: 1, pass: true, new_failures: [], tree: null }));
  assert.deepEqual(evidenceProblems(root, config, { ...loadState(root), phase: 'GATE' }, 'CODE_REVIEW'), []);
  writeFileSync(join(root, 'src/renderer/notes/total.ts'), 'export const total = 5;\n');
  assert.doesNotMatch(buildPr(root, config, loadState(root)), /Changed after this gate result/, 'a gate without a tree says nothing');
});

test('treeDiff: a non-ASCII path comes back as it is, not quoted, so a change after the gate is seen', () => {
  const root = repo();
  mkdirSync(join(root, 'src/renderer/notes/facturación'), { recursive: true });
  const before = worktreeTree(root);
  writeFileSync(join(root, 'src/renderer/notes/facturación/total.ts'), 'export const t = 1;\n');
  assert.deepEqual(treeDiff(root, before, worktreeTree(root)), ['src/renderer/notes/facturación/total.ts']);
});

test('worktreeTree: sees a same-size edit made in the second in which git recorded the file', () => {
  const root = repo();
  const g = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim();
  g('config', 'core.trustctime', 'false'); // only the size and the modification time decide here
  const file = join(root, 'src/renderer/notes/total.ts');
  const then = new Date('2020-01-01T00:00:00Z');
  utimesSync(file, then, then);
  g('update-index', '--refresh'); // the index entry records that time
  utimesSync(join(root, '.git/index'), then, then); // and the index is exactly as old as its entry
  const before = worktreeTree(root);
  assert.equal(before, g('rev-parse', 'HEAD^{tree}'));
  writeFileSync(file, 'export const total = 2;\n'); // same size
  utimesSync(file, then, then); // same second
  // git compares the content when the index is not newer than the entry. A copy of the index that got a new
  // time would be newer than every entry, and the edit would be invisible.
  assert.equal(g('diff', '--name-only', before, worktreeTree(root)), 'src/renderer/notes/total.ts');
});

test('evidence: an override accepts a failed gate or review findings; it never replaces a missing result', () => {
  const root = repo();
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  for (const p of ['SETUP', 'GRILL', 'DRAFT', 'DESIGN_REVIEW', 'RESOLVE', 'APPROVAL', 'TESTS_FIRST', 'IMPLEMENT', 'GATE']) transition(root, p, {}, config.limits);
  const run = join(root, '.eh/runs/r1');
  const problems = (to) => evidenceProblems(root, config, loadState(root), to);
  logOverride(root, 'gate-fail', 'user: accept as-is');
  assert.deepEqual(problems('CODE_REVIEW'), ['no gate-r1.json for implement round 1: run gate.mjs (a gate-fail override accepts a failed gate; it does not replace a gate run)']);
  writeFileSync(join(run, 'gate-r1.json'), JSON.stringify({ round: 1, pass: false, new_failures: [{ check: 'lint', fp: 'x' }] }));
  assert.deepEqual(problems('CODE_REVIEW'), [], 'the override accepts the failed gate');
  transition(root, 'CODE_REVIEW', {}, config.limits);
  logOverride(root, 'review-findings', 'user: accept with known issues');
  assert.deepEqual(problems('DOCS_UPDATE'), ['no code-r1.md for implement round 1: spawn eh-code-reviewer (code-review.md) (a review-findings override accepts findings; it does not replace the review)']);
  writeFileSync(join(run, 'code-r1.md'), codeReport(1, '| CF-1-1 | major | src/a.ts | AC-1 | x | y | |\n'));
  assert.match(problems('DOCS_UPDATE').join(), /code-r1.md: CF-1-1: Location needs file:line/, 'the report must still pass its format check');
  writeFileSync(join(run, 'code-r1.md'), codeReport(1, '| CF-1-1 | major | src/a.ts:3 | AC-1 | x | y | |\n'));
  assert.deepEqual(problems('DOCS_UPDATE'), [], 'the override accepts the major finding');
});

test('evidence: state.mjs transition refuses without it and names the command that produces it', () => {
  const root = repo();
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  for (const p of ['SETUP', 'GRILL', 'DRAFT', 'DESIGN_REVIEW', 'RESOLVE', 'APPROVAL', 'TESTS_FIRST']) transition(root, p, {}, config.limits);
  const cli = (...args) => spawnSync(process.execPath, [join(plugin, 'scripts', 'state.mjs'), ...args], { cwd: root, encoding: 'utf8' });
  const r = cli('transition', 'IMPLEMENT', '--reason', 'tests red and locked');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /TESTS_FIRST -> IMPLEMENT needs evidence first:\n {2}- no baseline.json[^\n]*baseline\.mjs\n {2}- no locks.json[^\n]*locks\.mjs lock/);
  assert.equal(loadState(root).phase, 'TESTS_FIRST');
  writeFileSync(join(root, '.eh/runs/r1/baseline.json'), '{}');
  writeFileSync(join(root, '.eh/runs/r1/locks.json'), '{"at":"x","files":{}}');
  assert.equal(cli('transition', 'IMPLEMENT').status, 0);
  assert.equal(loadState(root).phase, 'IMPLEMENT');
  assert.equal(cli('transition', 'ABORTED', '--reason', 'stop').status, 0);
});

test('locks: lock, detect change, deletion and new test files', () => {
  const root = repo();
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  assert.throws(() => lock(root, config, loadState(root)), /no new or changed test file matches tests.unit/, 'locking zero tests is refused');
  assert.equal(lock(root, config, loadState(root), { noTests: true }), 1, 'all-manual run locks support files only');
  writeFileSync(join(root, 'src/renderer/notes/total.test.ts'), 'test("AC-1", () => {});\n');
  assert.equal(lock(root, config, loadState(root)), 2);
  // Brace globs (EH-4743: src/renderer/**/*.test.{ts,tsx} matched nothing, so the guard blocked every test file and nothing got locked).
  writeFileSync(join(root, 'src/renderer/notes/view.test.tsx'), 'test("AC-2", () => {});\n');
  const braced = { ...config, tests: { ...config.tests, unit: ['src/renderer/**/*.test.{ts,tsx}'] } };
  assert.equal(lock(root, braced, loadState(root)), 3);
  assert.equal(matchesGlobs('src/renderer/a/b.test.tsx', ['src/renderer/**/*.test.{ts,tsx}']), true);
  assert.equal(matchesGlobs('src/renderer/b.test.js', ['src/renderer/**/*.test.{ts,tsx}']), false);
  assert.equal(matchesGlobs('a{b', ['a{b']), true, 'an unclosed brace is literal');
  lock(root, config, loadState(root));
  assert.deepEqual(verify(root, config, loadState(root)), { changed: [], deleted: [], added: [] });
  writeFileSync(join(root, 'src/renderer/notes/__mocks__/api.ts'), 'export const x = 1;\n');
  writeFileSync(join(root, 'src/renderer/notes/other.test.ts'), 'test("x", () => {});\n');
  const v = verify(root, config, loadState(root));
  assert.deepEqual(v.changed, ['src/renderer/notes/__mocks__/api.ts']);
  assert.deepEqual(v.added, ['src/renderer/notes/other.test.ts']);
});

// A repo whose base commit already has tests: the run may change or delete them.
function repoWithTests() {
  const root = repo();
  writeFileSync(join(root, 'src/renderer/notes/round.test.ts'), 'test("rounds to one decimal", () => {\n  expect(round(1.46)).toBe(1.5);\n  expect(round(1.44)).toBe(1.4);\n});\n');
  writeFileSync(join(root, 'src/renderer/notes/old.test.ts'), 'test("old", () => { expect(1).toBe(1); });\n');
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'tests'], { cwd: root });
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  return root;
}

test('locks: an existing test deleted after the lock is reported and fails the gate; one deleted before it, or relocked, is not', async () => {
  const root = repoWithTests();
  writeFileSync(join(root, 'src/renderer/notes/total.test.ts'), 'test("AC-1", () => {});\n');
  rmSync(join(root, 'src/renderer/notes/old.test.ts')); // deleted in TESTS_FIRST, before the lock
  lock(root, config, loadState(root));
  assert.deepEqual(readLocks(root, config, loadState(root)).deleted, ['src/renderer/notes/old.test.ts']);
  assert.deepEqual(verify(root, config, loadState(root)), { changed: [], deleted: [], added: [] }, 'a deletion made before the lock is approved with it');
  rmSync(join(root, 'src/renderer/notes/round.test.ts')); // never locked: it was not changed in TESTS_FIRST
  assert.deepEqual(verify(root, config, loadState(root)).deleted, ['src/renderer/notes/round.test.ts']);
  const cfg = { ...config, commands: { ...config.commands, typecheck: 'node -e "0"', unit_related: 'node -e "0" {files}', unit_files: 'node -e "0" {files}' } };
  delete cfg.commands.lint; delete cfg.commands.lint_files;
  writeFileSync(runPaths(root, cfg, loadState(root)).baseline, JSON.stringify({ files: [], lint: [], typecheck: [], unit: [] }));
  const r = await runGate(root, cfg, loadState(root));
  assert.equal(r.checks.locks, 'fail');
  assert.deepEqual(r.new_failures, [{ check: 'locks', fp: 'deleted: src/renderer/notes/round.test.ts' }]);
  relock(root, config, loadState(root), ['src/renderer/notes/round.test.ts']);
  assert.deepEqual(verify(root, config, loadState(root)), { changed: [], deleted: [], added: [] }, 'the user ruled on the deletion');
  assert.deepEqual(readLocks(root, config, loadState(root)).deleted, ['src/renderer/notes/old.test.ts', 'src/renderer/notes/round.test.ts']);
});

test('pr.md: existing tests the run changed or deleted are listed with their counts', () => {
  const root = repoWithTests();
  const section = () => /## Existing tests changed or deleted\n([\s\S]*?)\n\n## /.exec(buildPr(root, config, loadState(root)))[1];
  const heads = [...buildPr(root, config, loadState(root)).matchAll(/^## (.+)$/gm)].map((m) => m[1]);
  assert.equal(heads[heads.indexOf('Acceptance criteria and tests') + 1], 'Existing tests changed or deleted');
  writeFileSync(join(root, 'src/renderer/notes/total.test.ts'), 'test("AC-1", () => {});\n');
  assert.equal(section(), 'None. The run added 1 new test file(s) and changed no existing one.');
  writeFileSync(join(root, 'src/renderer/notes/round.test.ts'), 'test("keeps two decimals", () => {\n  expect(round(1.46)).toBe(1.46);\n  expect(round(1.44)).toBe(1.4);\n});\n');
  rmSync(join(root, 'src/renderer/notes/old.test.ts'));
  writeFileSync(join(root, 'src/renderer/notes/__mocks__/api.ts'), 'export {};\nexport const extra = 1;\n');
  assert.equal(section(), [
    'These tests existed before the run. Check that every change is intended.',
    '- src/renderer/notes/__mocks__/api.ts: changed (+1 \u22120 lines)',
    '- src/renderer/notes/old.test.ts: deleted',
    '- src/renderer/notes/round.test.ts: changed (+2 \u22122 lines, 1 expectation line(s) removed or rewritten)',
  ].join('\n'));
});

test('lib: files at base and diff counts', () => {
  const root = repoWithTests();
  assert.deepEqual(filesAtBase(root, loadState(root).base_commit).filter((f) => f.endsWith('.test.ts')), ['src/renderer/notes/old.test.ts', 'src/renderer/notes/round.test.ts']);
  assert.deepEqual(filesAtBase(root, null), []);
  writeFileSync(join(root, 'src/renderer/notes/round.test.ts'), 'test("rounds", () => {\n  assert.equal(round(1.46), 1.5);\n});\n-- a line that starts with dashes\n');
  assert.deepEqual(diffCounts(root, loadState(root).base_commit, 'src/renderer/notes/round.test.ts'), { added: 3, removed: 3, expectations: 2 });
});

test('state: override is logged without changing phase', () => {
  const root = repo();
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  logOverride(root, 'gate-fail', 'user accepted known lint debt');
  const s = loadState(root);
  assert.equal(s.phase, 'DOCS_CHECK');
  assert.equal(s.overrides[0].kind, 'gate-fail');
  assert.throws(() => logOverride(root, 'x', ''), /needs a reason/);
});

test('hook scripts: path guard blocks via exit 2; no config means no-op', () => {
  const root = repo();
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  const hook = (payload) => spawnSync(process.execPath, [join(plugin, 'hooks', 'path-guard.mjs')], { input: JSON.stringify(payload), encoding: 'utf8' });
  const blocked = hook({ cwd: root, tool_name: 'Write', tool_input: { file_path: join(root, 'src/renderer/notes/total.ts') } });
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /may not write src\/renderer\/notes\/total.ts during DOCS_CHECK/);
  const plain = mkdtempSync(join(tmpdir(), 'eh-plain-'));
  assert.equal(hook({ cwd: plain, tool_name: 'Write', tool_input: { file_path: join(plain, 'a.ts') } }).status, 0);
  const start = (source) => spawnSync(process.execPath, [join(plugin, 'hooks', 'session-start.mjs')], { input: JSON.stringify({ cwd: root, source }), encoding: 'utf8' }).stdout;
  assert.match(start('startup'), /active run r1/);
  assert.match(start('compact'), /compacted mid-run[\s\S]*ORCHESTRATOR\.md[\s\S]*docs-check\.md/);
  assert.equal(spawnSync(process.execPath, [join(plugin, 'hooks', 'session-start.mjs')], { input: JSON.stringify({ cwd: plain, source: 'startup' }), encoding: 'utf8' }).stdout, '');
});

test('hook scripts: an invalid config during a run keeps the guard on; only reads and the main session\'s repair go through', () => {
  const root = repo();
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  const hook = (payload) => spawnSync(process.execPath, [join(plugin, 'hooks', 'path-guard.mjs')], { input: JSON.stringify({ cwd: root, ...payload }), encoding: 'utf8' });
  const imp = { agent_type: 'eh:eh-implementer' };
  const cases = () => ({
    implWrite: hook({ tool_name: 'Write', tool_input: { file_path: join(root, 'src/renderer/notes/total.ts') }, ...imp }),
    implBash: hook({ tool_name: 'Bash', tool_input: { command: 'npx jest' }, ...imp }),
    stateWrite: hook({ tool_name: 'Write', tool_input: { file_path: join(root, '.eh/runs/r1/state.json') } }),
    configEdit: hook({ tool_name: 'Edit', tool_input: { file_path: join(root, 'eh.config.json') } }),
    configWriteByAgent: hook({ tool_name: 'Write', tool_input: { file_path: join(root, 'eh.config.json') }, ...imp }),
    read: hook({ tool_name: 'Read', tool_input: { file_path: join(root, 'src/renderer/notes/total.ts') }, ...imp }),
    mainBash: hook({ tool_name: 'Bash', tool_input: { command: 'git checkout -- eh.config.json' } }),
    mainControl: hook({ tool_name: 'Bash', tool_input: { command: 'echo {} > .eh/runs/r1/state.json' } }),
  });
  // An unknown key is ignored (a warning): the guard decides exactly as with the plain config.
  const plainCases = Object.entries(cases()).map(([k, r]) => [k, r.status, r.stderr]);
  writeFileSync(join(root, 'eh.config.json'), JSON.stringify({ ...config, newer_key: true }));
  assert.deepEqual(Object.entries(cases()).map(([k, r]) => [k, r.status, r.stderr]), plainCases);
  for (const bad of ['{ broken', JSON.stringify({ ...config, limits: 'three' })]) {
    writeFileSync(join(root, 'eh.config.json'), bad);
    const c = cases();
    for (const k of ['implWrite', 'implBash', 'stateWrite', 'configWriteByAgent', 'mainControl']) assert.equal(c[k].status, 2, `${k} with ${bad.slice(0, 10)}`);
    for (const k of ['configEdit', 'read', 'mainBash']) assert.equal(c[k].status, 0, `${k} with ${bad.slice(0, 10)}`);
    assert.match(c.implWrite.stderr, /eh\.config\.json is invalid while run r1 is active \(.+\), so nothing can be checked\. Fix eh\.config\.json first; .*\/plugin marketplace update electron-harness/);
  }
  assert.match(cases().implWrite.stderr, /limits: required object/);
  // The user turned the guard off: it stays off.
  setKey(root, 'guard_off', true);
  assert.equal(cases().implWrite.status, 0);
  // No active run: nothing to guard.
  setKey(root, 'guard_off', false);
  transition(root, 'ABORTED', {}, config.limits);
  for (const [k, r] of Object.entries(cases())) assert.equal(r.status, 0, `${k} without an active run`);
});

test('hook scripts: renaming or deleting the config during a run keeps the guard on; a subagent may not move it', () => {
  const root = repo();
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  for (const p of ['SETUP', 'GRILL', 'DRAFT', 'DESIGN_REVIEW', 'RESOLVE', 'APPROVAL', 'TESTS_FIRST', 'IMPLEMENT']) transition(root, p, {}, config.limits);
  const imp = 'eh:eh-implementer';
  // The shell route that would switch the guard off: only the user or the main session changes the config.
  const sh = (command, agent) => decide({ root, config, state: loadState(root), lockedFiles: [], payload: { cwd: root, tool_name: 'Bash', tool_input: { command }, ...(agent ? { agent_type: agent } : {}) } });
  for (const cmd of ['mv eh.config.json x', 'rm eh.config.json', 'echo {} > eh.config.json', 'Remove-Item .\\eh.config.json', 'cp /tmp/c.json ./eh.config.json']) {
    for (const agent of [imp, 'eh:eh-test-writer', 'general-purpose']) {
      const d = sh(cmd, agent);
      assert.equal(d.allow, false, `${cmd} by ${agent}`);
      assert.match(d.reason, /may not change, move or delete eh\.config\.json: only the user or the main session changes it/);
    }
    assert.equal(sh(cmd).allow, true, `main session: ${cmd}`);
  }
  for (const cmd of ['cat eh.config.json', 'git diff eh.config.json', 'node -e "require(\'./eh.config.json\')"', 'mv eh.config.json.bak.old x.old']) assert.equal(sh(cmd, imp).allow, true, cmd);
  // The hook after a rename: the folder with .eh/active is the root; nothing but reads and the repair go through.
  const hook = (payload, cwd = root) => spawnSync(process.execPath, [join(plugin, 'hooks', 'path-guard.mjs')], { input: JSON.stringify({ cwd, ...payload }), encoding: 'utf8' });
  renameSync(join(root, 'eh.config.json'), join(root, 'eh.config.bak'));
  const stateWrite = hook({ tool_name: 'Write', tool_input: { file_path: join(root, '.eh/runs/r1/state.json') }, agent_type: imp });
  assert.equal(stateWrite.status, 2);
  assert.match(stateWrite.stderr, /eh\.config\.json is missing while run r1 is active, so nothing can be checked\. Restore it first: git checkout -- eh\.config\.json/);
  assert.equal(hook({ tool_name: 'Write', tool_input: { file_path: join(root, '.eh/runs/r1/state.json') } }).status, 2, 'the main session too');
  assert.equal(hook({ tool_name: 'Write', tool_input: { file_path: join(root, 'src/renderer/notes/total.ts') }, agent_type: imp }, join(root, 'src')).status, 2, 'from a subfolder');
  assert.equal(hook({ tool_name: 'Read', tool_input: { file_path: join(root, 'src/renderer/notes/total.ts') }, agent_type: imp }).status, 0);
  assert.equal(hook({ tool_name: 'Write', tool_input: { file_path: join(root, 'eh.config.json') } }).status, 0, 'the main session may restore it');
  assert.equal(hook({ tool_name: 'Bash', tool_input: { command: 'mv eh.config.bak eh.config.json' } }).status, 0);
  rmSync(join(root, 'eh.config.bak'));
  assert.equal(hook({ tool_name: 'Bash', tool_input: { command: 'npx jest' }, agent_type: imp }).status, 2, 'deleted, not only renamed');
  // No active run and no config: nothing to guard.
  rmSync(join(root, '.eh/active'));
  assert.equal(hook({ tool_name: 'Write', tool_input: { file_path: join(root, '.eh/runs/r1/state.json') }, agent_type: imp }).status, 0);
});

test('reviews: per-round reports in the run folder are joined into one docs file, design rounds first', () => {
  const root = repo();
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  mkdirSync(join(root, 'docs/notes/designs'), { recursive: true });
  const report = (kind, n, verdict) => `---\nkind: ${kind}\nround: ${n}\nverdict: ${verdict}\n---\n# ${kind} review r${n}: r1\n\n| ID | Severity | Location | Reference | Finding | Required change | Resolution |\n|----|----|----|----|----|----|----|\n\n## Not run\n- None.\n`;
  writeFileSync(join(root, '.eh/runs/r1/code-r1.md'), report('code', 1, 'approve'));
  writeFileSync(join(root, '.eh/runs/r1/design-r2.md'), report('design', 2, 'findings'));
  writeFileSync(join(root, '.eh/runs/r1/design-r1.md'), report('design', 1, 'findings'));
  assert.equal(bundleReviews(root, config, loadState(root)), 3);
  const out = readFileSync(join(root, 'docs/notes/designs/r1-reviews.md'), 'utf8');
  assert.deepEqual([...out.matchAll(/^## (.+)$/gm)].map((m) => m[1]), ['Design review r1 (verdict: findings)', 'Design review r2 (verdict: findings)', 'Code review r1 (verdict: approve)']);
  assert.match(out, /^### Not run$/m);
  assert.doesNotMatch(out, /^kind:/m);
});

test('subagent check: test writer must refresh red.md on re-entry', () => {
  const root = repo();
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  for (const p of ['SETUP', 'GRILL', 'DRAFT', 'DESIGN_REVIEW', 'RESOLVE', 'APPROVAL', 'TESTS_FIRST']) transition(root, p, {}, config.limits);
  const red = join(root, '.eh/runs/r1/red.md');
  writeFileSync(red, '# Red evidence\n');
  const check = () => spawnSync(process.execPath, [join(plugin, 'hooks', 'subagent-check.mjs')], { input: JSON.stringify({ cwd: root, agent_type: 'eh:eh-test-writer', last_assistant_message: 'RESULT: done' }), encoding: 'utf8' });
  assert.equal(check().status, 0);
  const old = new Date(Date.now() - 3600_000);
  utimesSync(red, old, old);
  const r = check();
  assert.equal(r.status, 2);
  assert.match(r.stderr, /earlier pass/);
});

test('subagent check: a code reviewer whose blocker has no file:line or a free-text reference is sent back', () => {
  const root = repo();
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  for (const p of ['SETUP', 'GRILL', 'DRAFT', 'DESIGN_REVIEW', 'RESOLVE', 'APPROVAL', 'TESTS_FIRST', 'IMPLEMENT', 'GATE', 'CODE_REVIEW']) transition(root, p, {}, config.limits);
  const report = join(root, '.eh/runs/r1/code-r1.md');
  const check = () => spawnSync(process.execPath, [join(plugin, 'hooks', 'subagent-check.mjs')], { input: JSON.stringify({ cwd: root, agent_type: 'eh:eh-code-reviewer', last_assistant_message: 'RESULT: changes-required' }), encoding: 'utf8' });
  writeFileSync(report, codeReport(1, '| CF-1-1 | blocker | src/a.ts | AC-1 | x | y | |\n| CF-1-2 | major | src/a.ts:3 | the design | x | y | |\n'));
  const r = check();
  assert.equal(r.status, 2);
  assert.match(r.stderr, /CF-1-1: Location needs file:line/);
  assert.match(r.stderr, /CF-1-2: Reference must be AC-n, R-NNN, D-NNN, <run-id>\/D-n, G-NN or C-n/);
  writeFileSync(report, codeReport(1, '| CF-1-1 | blocker | src/a.ts:1 | AC-1 | x | y | |\n'));
  assert.equal(check().status, 0);
});

test('helpers: chunking, front matter, runner detection, checklist', () => {
  const batches = chunkFiles(Array.from({ length: 500 }, (_, i) => `src/some/long/path/file-${i}.ts`), 1000);
  assert.ok(batches.length > 1 && batches.every((b) => b.join('" "').length < 1000));
  assert.deepEqual(frontMatter('---\nmodules: [a, b]\nstatus: draft\n---\n'), { modules: ['a', 'b'], status: 'draft' });
  assert.equal(runnerOf('npx jest --findRelatedTests {files}'), 'jest');
  assert.equal(runnerOf('npx vitest related --run {files}'), 'vitest');
  const cl = makeChecklist(readFileSync(join(plugin, 'templates', 'CODING_RULES.md'), 'utf8'));
  assert.match(cl, /R-010 — Preload exposes a minimal API/);
  assert.match(cl, /R-001 .*\[eslint:no-restricted-imports\]/);
  for (const head of ['R-025 — No magic strings', 'R-026 — Every change has a test', "R-027 — Don't repeat yourself"]) assert.ok(cl.includes(`${head} (all)`), head);
  // Partly linted rules stay with the reviewer; lint-only ones don't; advisory is marked.
  const reviewPart = cl.split('## ESLint-enforced')[0];
  assert.match(reviewPart, /R-030 .*lint catches part/);
  assert.doesNotMatch(reviewPart, /R-038 /);
  assert.match(cl, /R-041 — No inline styles \(renderer, advisory\)/);
  assert.equal(checklistIds(cl).length, (readFileSync(join(plugin, 'templates', 'CODING_RULES.md'), 'utf8').match(/^## R-\d{3}/gm)).length);
});

test('baseline: SETUP typecheck runs detached and TESTS_FIRST reuses it', async () => {
  const root = repo();
  const cfg = JSON.parse(readFileSync(join(root, 'eh.config.json'), 'utf8'));
  delete cfg.commands.lint; delete cfg.commands.lint_files;
  cfg.commands.typecheck = `node -e "console.log('src/a.ts(1,2): error TS1: boom');process.exit(1)"`;
  cfg.commands.unit_related = 'node -e "0" {files}';
  writeFileSync(join(root, 'eh.config.json'), JSON.stringify(cfg, null, 2));
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'cfg'], { cwd: root });
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  const state = loadState(root);
  detachTypecheck(root, cfg, state);
  mkdirSync(join(root, 'docs/notes/designs'), { recursive: true });
  writeFileSync(join(root, 'docs/notes/designs/r1.md'), '## Detailed Implementation Plan\n#### 1. `src/renderer/notes/total.ts` (Modify)\n');
  const b = await takeBaseline(root, cfg, state);
  assert.equal(b.typecheck_from_setup, true, 'waited for and reused the detached run');
  assert.deepEqual(b.typecheck, ['src/a.ts|TS1|boom']);
  assert.equal('build' in b, false, 'no build in the baseline');
});

test('gate: lint, typecheck and tests run in parallel and still compare with the baseline', async () => {
  const root = repo();
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  const state = loadState(root);
  writeFileSync(join(root, 'src/renderer/notes/total.test.ts'), 'test("AC-1", () => {});\n');
  lock(root, config, state);
  writeFileSync(join(root, 'src/renderer/notes/total.ts'), 'export const total = 1;\n');
  const wait = (body) => `node -e "setTimeout(() => { ${body} }, 1500)"`;
  const cfg = { ...config, commands: { ...config.commands,
    lint_files: `${wait('process.exit(0)')} {files}`,
    typecheck: wait("console.log('src/old.ts(1,2): error TS1: old');console.log('src/new.ts(1,2): error TS2: new');process.exit(1)"),
    unit_related: `${wait('process.exit(0)')} {files}`,
    unit_files: `${wait('process.exit(0)')} {files}`,
  } };
  writeFileSync(runPaths(root, cfg, state).baseline, JSON.stringify({ files: ['src/renderer/notes/total.ts'], lint: [], typecheck: ['src/old.ts|TS1|old'], unit: [] }));
  const r = await runGate(root, cfg, state);
  assert.deepEqual(r.new_failures, [{ check: 'typecheck', fp: 'src/new.ts|TS2|new' }], 'only the new tsc error counts');
  assert.equal(r.checks.locks, 'ok');
  // Serial: lint 1.5 + typecheck 1.5 + unit 3 (related, then files) = 6s. Parallel: about 3s, the unit branch.
  assert.ok(r.ms.total < 5000, `took ${r.ms.total}ms; the checks did not run in parallel`);
});


test('gate: with Jest or Vitest, a locked test file that reports no test fails the unit check', async () => {
  const root = repo();
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  const state = loadState(root);
  writeFileSync(join(root, 'src/renderer/notes/total.test.ts'), 'test("AC-1", () => {});\n');
  lock(root, config, state);
  // A stand-in for Jest: writes the --outputFile report, with no test or with one passed test per file.
  const bin = mkdtempSync(join(tmpdir(), 'eh-bin-'));
  writeFileSync(join(bin, 'fake-jest.cjs'), `const a = process.argv.slice(2);
const out = a.find((x) => x.startsWith('--outputFile=')).slice(13).replace(/^"|"$/g, '');
const files = a.slice(1).filter((x) => !x.startsWith('--'));
const testResults = a[0] === 'none' ? [] : files.map((f) => ({ name: f, status: 'passed', assertionResults: [{ status: 'passed', fullName: 'AC-1', title: 'AC-1', ancestorTitles: [] }] }));
require('fs').writeFileSync(out, JSON.stringify({ testResults }));
`);
  const cfg = (mode) => {
    const c = { ...config, commands: { ...config.commands, typecheck: 'node -e "0"', unit_related: `node "${join(bin, 'fake-jest.cjs')}" ${mode} {files}`, unit_files: `node "${join(bin, 'fake-jest.cjs')}" ${mode} {files}` } };
    delete c.commands.lint; delete c.commands.lint_files;
    return c;
  };
  writeFileSync(runPaths(root, config, state).baseline, JSON.stringify({ files: [], lint: [], typecheck: [], unit: [] }));
  const none = await runGate(root, cfg('none'), state);
  assert.equal(none.pass, false);
  assert.equal(none.checks.unit, 'fail');
  assert.deepEqual(none.new_failures, [{ check: 'unit', fp: "src/renderer/notes/total.test.ts::<no test ran> the runner reported no test for this file (check the runner's test match settings and tests.unit in eh.config.json)" }]);
  assert.equal(none.unit_counts.ran, 0);
  const ok = await runGate(root, cfg('pass'), state);
  assert.equal(ok.pass, true, JSON.stringify(ok.new_failures));
  assert.equal(ok.unit_counts.ran, 1);
});

test('small run: one module, no IPC change, no durable decision, 1 to 3 planned files', () => {
  const st = { modules: { primary: 'notes', others: [], new: [] } };
  const dec = (scope) => `### G-01 — x\n- Question: q\n- Answer: a\n- Why: w\n- Source: user\n- Scope: ${scope}\n`;
  assert.deepEqual(smallRun(st, design(), dec('ticket-only')), { small: true, why: [] });
  const why = (s, d, de) => smallRun(s, d, de).why.join('; ');
  assert.match(why(st, design(), dec('durable')), /durable decision/);
  assert.match(why({ modules: { primary: 'notes', others: ['x'], new: [] } }, design(), ''), /more than one module/);
  assert.match(why(st, design().replace('## Process and IPC impact\nNone.', '## Process and IPC impact\nNew channel notes:get.'), ''), /processes or IPC/);
  const four = design().replace('#### 1. `src/renderer/notes/total.ts` (Modify)', ['a', 'b', 'c', 'd'].map((x) => `- \`src/renderer/notes/${x}.ts\``).join('\n'));
  assert.match(why(st, four, ''), /names 4 files/);
});

test('worktree snapshot: tree id changes with the working tree, real index untouched', () => {
  const root = repo();
  const before = worktreeTree(root);
  writeFileSync(join(root, 'src/renderer/notes/new.ts'), 'export const n = 1;\n');
  const after = worktreeTree(root);
  assert.notEqual(before, after);
  assert.match(execFileSync('git', ['diff', '--name-only', before, after], { cwd: root, encoding: 'utf8' }), /src\/renderer\/notes\/new\.ts/);
  assert.equal(execFileSync('git', ['diff', '--cached', '--name-only'], { cwd: root, encoding: 'utf8' }), '', 'nothing staged in the real index');
});

test('design: a run id ending in G-<n> is not a G-entry citation, and two ids joined by a slash are two ids', () => {
  const c = { ...ctx, gIds: new Set(['G-01']), dIds: new Map([['BUG-12/D-1', 'active'], ['D-003', 'active'], ['D-004', 'active']]) };
  assert.deepEqual(checkDesignFile(design().replace('(G-01)', '(BUG-12/D-1)'), c), [], 'BUG-12/D-1 holds no G-12');
  assert.deepEqual(checkDesignFile(design().replace('(G-01)', '(G-01/D-003)'), c), []);
  assert.deepEqual(checkDesignFile(design().replace('(G-01)', '(D-003/D-004)'), c), []);
  assert.match(checkDesignFile(design().replace('(G-01)', '(D-003/D-009)'), c).join('\n'), /AC-1: D-009 is not a decision of any module/);
});

test('guard: the frozen-file rule ignores case (decisions.md is DECISIONS.md on Windows and macOS)', () => {
  const root = repo();
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  for (const p of ['SETUP', 'GRILL', 'DRAFT', 'DESIGN_REVIEW', 'RESOLVE', 'APPROVAL', 'TESTS_FIRST', 'IMPLEMENT', 'GATE', 'CODE_REVIEW', 'DOCS_UPDATE']) transition(root, p, {}, config.limits);
  const w = (file) => decide({ root, config, state: loadState(root), lockedFiles: [], payload: { cwd: root, tool_name: 'Write', tool_input: { file_path: join(root, file) }, agent_type: 'eh:eh-docs-updater' } });
  assert.match(w('docs/notes/decisions.md').reason ?? '', /frozen/);
  assert.match(w('docs/notes/Decisions/r0.md').reason ?? '', /another run/);
  assert.equal(w('docs/notes/decisions/R1.md').allow, true, "the run's own file in another case");
});

test('design: a <run-id>/D-n in two modules resolves in the run\'s primary module first', () => {
  const root = repo();
  const cfg = { ...config, modules: { notes: { paths: ['src/b/**'], docs: 'docs/notes' }, patients: { paths: ['src/p/**'], docs: 'docs/patients' } } };
  const entry = (sup = '') => `## r1/D-1 — t\n- Date: 2026-12-01 · Ticket: none\n- Decision: a\n- Why: b\n${sup}`;
  for (const m of ['notes', 'patients']) { mkdirSync(join(root, `docs/${m}/decisions`), { recursive: true }); writeFileSync(join(root, `docs/${m}/decisions/r1.md`), entry()); }
  writeFileSync(join(root, 'docs/notes/decisions/r2.md'), '## r2/D-1 — u\n- Date: 2026-12-02 · Ticket: none\n- Supersedes: r1/D-1\n- Decision: a\n- Why: b\n');
  assert.equal(decisionStatuses(root, cfg, ['notes']).get('r1/D-1'), 'superseded by r2/D-1');
  assert.equal(decisionStatuses(root, cfg, ['patients']).get('r1/D-1'), 'active');
});

test('decisions stop check: a git mv or a non-ASCII module folder is still caught; the undo hint keeps the path as it is', () => {
  const root = repo();
  const g = (...a) => execFileSync('git', a, { cwd: root });
  const old = '# decisions\n\n## D-001 — Floats for money\n- Date: 2026-01-01 · Ticket: none · Status: active\n- Decision: x\n- Why: y\n';
  for (const d of ['docs/notes', 'docs/facturación']) { mkdirSync(join(root, d), { recursive: true }); writeFileSync(join(root, d, 'DECISIONS.md'), old); }
  mkdirSync(join(root, 'docs/Billing2/decisions'), { recursive: true });
  writeFileSync(join(root, 'docs/Billing2/decisions/EH-7.md'), '## EH-7/D-1 — t\n');
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'docs');
  g('mv', 'docs/notes/DECISIONS.md', 'docs/notes/moved.md');
  assert.match(forbiddenDecisionChanges(root, 'docs/notes', 'r1').join('\n'), /docs\/notes\/DECISIONS\.md is frozen/, 'a staged rename names the old path too');
  writeFileSync(join(root, 'docs/facturación/DECISIONS.md'), old.replace('active', 'superseded by r1/D-1'));
  assert.match(forbiddenDecisionChanges(root, 'docs/facturación', 'r1').join('\n'), /docs\/facturación\/DECISIONS\.md is frozen/, 'git does not quote the path');
  writeFileSync(join(root, 'docs/Billing2/decisions/EH-7.md'), '## EH-7/D-1 — u\n');
  const [msg] = forbiddenDecisionChanges(root, 'docs/Billing2', 'EH-8');
  assert.match(msg, /git checkout HEAD -- docs\/Billing2\/decisions\/EH-7\.md/, 'the path in the hint is not lowercased');
  assert.deepEqual(forbiddenDecisionChanges(root, 'docs/notes2', 'eh-7'), [], "the run's own file in another case is its own, as in the guard");
});

test('start: a run of a ticket whose earlier run already has a decisions file gets the next free id', () => {
  const root = repo();
  mkdirSync(join(root, 'docs/notes/decisions'), { recursive: true });
  writeFileSync(join(root, 'docs/notes/decisions/EH-12.md'), '## EH-12/D-1 — t\n');
  writeFileSync(join(root, 'docs/notes/decisions/eh-12-2.md'), '## eh-12-2/D-1 — t\n');
  const s = initRun(root, { id: 'EH-12', type: 'fix', title: 't', ticket: 'EH-12' });
  assert.equal(s.id, 'EH-12-3', 'skips EH-12 and (any case) EH-12-2');
  assert.equal(s.ticket, 'EH-12');
  assert.equal(loadState(root).id, 'EH-12-3');
  const fresh = repo();
  assert.equal(initRun(fresh, { id: 'EH-12', type: 'fix', title: 't' }).id, 'EH-12', 'no decisions file: the ticket stays the id');
  const long = repo();
  const id = `A${'b'.repeat(63)}`;
  mkdirSync(join(long, 'docs/notes/decisions'), { recursive: true });
  writeFileSync(join(long, `docs/notes/decisions/${id}.md`), '');
  assert.equal(initRun(long, { id, type: 'fix', title: 't' }).id, `${id.slice(0, 62)}-2`, 'stays within 64 characters');
});
