// Run: node --test D:/eh/tests
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync, readdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync, spawnSync } from 'node:child_process';
import { validateConfig, checkConfig } from '../scripts/check-config.mjs';
import { initRun, transition, setKey, loadState } from '../scripts/state.mjs';
import { checkArchitecture, checkDecisions, checkModuleDocs, lineRefs } from '../scripts/check-docs.mjs';
import { matchesGlobs, loadDecisions, parseRunDecisions, decisionIds, isDecisionId } from '../scripts/lib.mjs';
import { compareRules } from '../scripts/eslint-check.mjs';
import { parseRules, atLeast } from '../scripts/doctor.mjs';
import { cbmAsset, CBM } from '../scripts/deps.mjs';
import { lint, lintContent } from '../scripts/checks.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const tpl = (f) => join(here, '..', 'templates', f);
const template = JSON.parse(readFileSync(tpl('eh.config.json'), 'utf8'));
const limits = template.limits;

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'eh-test-'));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  copyFileSync(tpl('eh.config.json'), join(dir, 'eh.config.json'));
  return dir;
}

test('config: template is valid', () => assert.deepEqual(validateConfig(template), []));

test('config: broken config names each problem', () => {
  const bad = structuredClone(template);
  bad.version = 2;
  bad.commands.unit_files = 'npx vitest run';
  delete bad.processes.preload;
  bad.limits.implement_rounds = 0;
  bad.typo = true;
  const { errors, warnings } = checkConfig(bad);
  for (const want of ['version: must be 1', 'commands.unit_files: must contain the {files}', 'processes.preload: required', 'limits.implement_rounds']) assert.match(errors.join('\n'), new RegExp(want.replace(/[{}.]/g, '\\$&')));
  assert.deepEqual(warnings, ['typo: unknown key, ignored (allowed: version, ticket_pattern, processes, modules, tests, commands, limits, worktree_dir, secrets, grill_checklist, models, pr_provider, min_harness_version, gate)'], 'an unknown key is a warning, not an error');
  assert.equal(validateConfig(bad).some((e) => /typo/.test(e)), false);
});

test('config: no ESLint = lint and lint_files both left out; one alone is an error', () => {
  const noLint = structuredClone(template);
  delete noLint.commands.lint;
  delete noLint.commands.lint_files;
  assert.deepEqual(validateConfig(noLint), []);
  const half = structuredClone(template);
  delete half.commands.lint;
  assert.match(validateConfig(half).join(' '), /set both/);
});

test('lint: skips without lint_files instead of running undefined', async () => {
  const cfg = { commands: {} };
  assert.deepEqual(await lint(process.cwd(), cfg, ['a.ts']), { fps: [], crashes: [], ms: 0, skipped: true });
  assert.deepEqual(await lintContent(process.cwd(), cfg, 'a.ts', 'x'), []);
});

test('state: happy path to DONE clears active', () => {
  const root = repo();
  initRun(root, { id: 'EH-1', type: 'fix', title: 't' });
  for (const p of ['SETUP', 'GRILL', 'DRAFT', 'DESIGN_REVIEW', 'RESOLVE', 'APPROVAL', 'TESTS_FIRST', 'IMPLEMENT', 'GATE', 'CODE_REVIEW', 'DOCS_UPDATE', 'FINISH', 'DONE']) transition(root, p, {}, limits);
  assert.equal(existsSync(join(root, '.eh', 'active')), false);
  assert.throws(() => initRun(root, { id: 'EH-1', type: 'fix', title: 't' }), /already exists/);
});

test('state: refuses illegal transitions and a second active run', () => {
  const root = repo();
  initRun(root, { id: 'a', type: 'feature', title: 't' });
  assert.throws(() => transition(root, 'IMPLEMENT', {}, limits), /DOCS_CHECK -> IMPLEMENT is not allowed/);
  assert.throws(() => initRun(root, { id: 'b', type: 'feature', title: 't' }), /already active/);
  assert.throws(() => setKey(root, 'phase', 'DONE'), /changed only by init\/transition/);
});

test('state: implement cap needs an override and logs it', () => {
  const root = repo();
  initRun(root, { id: 'r', type: 'fix', title: 't' });
  for (const p of ['SETUP', 'GRILL', 'DRAFT', 'DESIGN_REVIEW', 'RESOLVE', 'APPROVAL', 'TESTS_FIRST', 'IMPLEMENT']) transition(root, p, {}, limits);
  for (let i = 2; i <= limits.implement_rounds; i++) { transition(root, 'GATE', {}, limits); transition(root, 'IMPLEMENT', {}, limits); }
  transition(root, 'GATE', {}, limits);
  assert.throws(() => transition(root, 'IMPLEMENT', {}, limits), /CAP: implement round 3 of 3/);
  const s = transition(root, 'IMPLEMENT', { override: 'user chose one more round' }, limits);
  assert.equal(s.rounds.implement, 4);
  assert.equal(s.overrides[0].reason, 'user chose one more round');
});

test('state: DRAFT -> APPROVAL only after a first approval', () => {
  const root = repo();
  initRun(root, { id: 'd', type: 'feature', title: 't' });
  for (const p of ['SETUP', 'GRILL', 'DRAFT']) transition(root, p, {}, limits);
  assert.throws(() => transition(root, 'APPROVAL', {}, limits), /skips design review/);
  transition(root, 'APPROVAL', { small: true }, limits);
  assert.equal(loadState(root).phase, 'APPROVAL', 'a checked small run may skip design review');
  transition(root, 'DRAFT', {}, limits);
  for (const p of ['DESIGN_REVIEW', 'RESOLVE', 'APPROVAL', 'DRAFT', 'APPROVAL']) transition(root, p, {}, limits);
  assert.equal(loadState(root).phase, 'APPROVAL');
});

test('docs: empty template fails, filled sections pass', () => {
  const t = readFileSync(tpl('ARCHITECTURE.md'), 'utf8');
  assert.equal(checkArchitecture(t).length, 7);
  const filled = t.replace(/<!--[\s\S]*?-->/g, 'None.');
  assert.deepEqual(checkArchitecture(filled), []);
});

test('docs: the per-run decisions template is valid, and so is the format its comment shows', () => {
  const t = readFileSync(tpl('DECISIONS.md'), 'utf8');
  assert.deepEqual(parseRunDecisions(t, 'r1').errors, []);
  const filled = t.replaceAll('{{module}}', 'notes').replaceAll('{{run_id}}', 'r1');
  assert.deepEqual(parseRunDecisions(filled, 'r1').errors, []);
  // The example entry in the comment, uncommented, parses as documented.
  const example = /^## r1\/D-1 — [\s\S]*?(?=-->)/m.exec(filled)[0].replace('YYYY-MM-DD', '2026-12-01').replace('<run-id>', 'r0');
  const r = parseRunDecisions(example, 'r1');
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.entries.map((e) => [e.id, e.supersedes, e.design]), [['r1/D-1', ['D-003', 'r0/D-2'], 'designs/r1.md']]);
});

test('docs: old-format DECISIONS.md entries are still checked; bad entries are named', () => {
  assert.deepEqual(checkDecisions('# notes: decisions\n\n## D-001 — a\n- Date: 2026-01-01 · Ticket: none · Status: superseded by D-002\n- Decision: x\n- Why: y\n\n## D-002 — b\n- Date: 2026-01-02 · Ticket: EH-1 · Status: active\n- Decision: x\n- Why: y\n'), []);
  const md ='# x\n\n## D-002 — a\n- Date: 2026-01-01 · Ticket: none · Status: active\n- Decision: x\n- Why: y\n\n## D-001 — b\n- Date: 2026-01-01 · Ticket: none · Status: maybe\n- Decision: x\n';
  const errs = checkDecisions(md).join('\n');
  assert.match(errs, /D-001: Status must be/);
  assert.match(errs, /D-001: "- Why:" is missing/);
  assert.match(errs, /out of order/);
});

// A module docs folder from { 'relative/path.md': body }.
function docsDir(files) {
  const dir = mkdtempSync(join(tmpdir(), 'eh-docs-'));
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), body);
  }
  return dir;
}
const oldEntry = (id, status = 'active') => `## ${id} — old ${id}\n- Date: 2026-01-01 · Ticket: none · Status: ${status}\n- Decision: x\n- Why: y\n\n`;
const runEntry = (id, extra = '') => `## ${id} — new ${id}\n- Date: 2026-12-01 · Ticket: EH-1\n${extra}- Decision: x\n- Why: y\n- Design: designs/x.md\n\n`;
const runFile = (...entries) => `# notes: decisions\n\n${entries.join('')}`;
const statuses = (dir) => Object.fromEntries(loadDecisions(dir).entries.map((e) => [e.id, e.status]));
const filledArch = () => readFileSync(tpl('ARCHITECTURE.md'), 'utf8').replace(/<!--[\s\S]*?-->/g, 'None.');

test('decisions: two runs on one module both number from D-1, each in its own file, without a clash', () => {
  const dir = docsDir({
    'decisions/EH-1.md': runFile(runEntry('EH-1/D-1')),
    'decisions/EH-1-filters.md': runFile(runEntry('EH-1-filters/D-1')),
  });
  const r = loadDecisions(dir);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.entries.map((e) => [e.id, e.file, e.run, e.status]).sort(), [
    ['EH-1-filters/D-1', 'decisions/EH-1-filters.md', 'EH-1-filters', 'active'],
    ['EH-1/D-1', 'decisions/EH-1.md', 'EH-1', 'active'],
  ]);
});

test('decisions: "Supersedes: D-003" in a run file supersedes the old entry; DECISIONS.md is never written', () => {
  const old = `# notes: decisions\n\n${oldEntry('D-001')}${oldEntry('D-003')}`;
  const dir = docsDir({
    'ARCHITECTURE.md': filledArch(),
    'DECISIONS.md': old,
    'decisions/EH-2.md': runFile(runEntry('EH-2/D-1', '- Supersedes: D-003\n')),
  });
  const before = readFileSync(join(dir, 'DECISIONS.md'));
  const r = loadDecisions(dir);
  assert.deepEqual(r.errors, []);
  const d3 = r.entries.find((e) => e.id === 'D-003');
  assert.equal(d3.status, 'superseded by EH-2/D-1');
  assert.deepEqual(d3.supersededBy, ['EH-2/D-1']);
  assert.equal(d3.file, 'DECISIONS.md');
  assert.equal(statuses(dir)['D-001'], 'active');
  assert.deepEqual(r.entries.find((e) => e.id === 'EH-2/D-1').supersedes, ['D-003']);
  assert.deepEqual(checkModuleDocs(dirname(dir), dir.split(/[\\/]/).pop()), []);
  assert.ok(readFileSync(join(dir, 'DECISIONS.md')).equals(before), 'DECISIONS.md byte for byte unchanged');
});

test('decisions: a new entry supersedes other new entries, several ids on one Supersedes line', () => {
  const dir = docsDir({
    'DECISIONS.md': oldEntry('D-001'),
    'decisions/r1.md': runFile(runEntry('r1/D-1'), runEntry('r1/D-2'), runEntry('r1/D-3')),
    'decisions/r2.md': runFile(runEntry('r2/D-1', '- Supersedes: r1/D-1, r1/D-2, D-001\n')),
    'decisions/r3.md': runFile(runEntry('r3/D-1', '- Supersedes: r1/D-1\n')),
  });
  assert.deepEqual(loadDecisions(dir).errors, []);
  assert.deepEqual(statuses(dir), {
    'D-001': 'superseded by r2/D-1',
    'r1/D-1': 'superseded by r2/D-1, r3/D-1',
    'r1/D-2': 'superseded by r2/D-1',
    'r1/D-3': 'active',
    'r2/D-1': 'active',
    'r3/D-1': 'active',
  });
});

test('decisions: duplicate ids, a wrong run id, a missing Supersedes target, missing fields and a Status line are named', () => {
  const errs = (body) => loadDecisions(docsDir({ 'DECISIONS.md': oldEntry('D-001'), 'decisions/r1.md': body })).errors.join('\n');
  assert.match(errs(runFile(runEntry('r1/D-1'), runEntry('r1/D-1'))), /decisions\/r1\.md: r1\/D-1 is a duplicate id/);
  assert.match(errs(runFile(runEntry('r2/D-1'))), /decisions\/r1\.md: r2\/D-1: the run id in a decision id must be the file name/);
  assert.match(errs(runFile(runEntry('r1/D-1', '- Supersedes: D-009\n'))), /r1\/D-1 supersedes D-009, which is not a decision of this module/);
  assert.match(errs(runFile(runEntry('r1/D-1', '- Supersedes: r9/D-1\n'))), /r1\/D-1 supersedes r9\/D-1, which is not a decision of this module/);
  assert.match(errs(runFile(runEntry('r1/D-1', '- Supersedes: r1/D-1\n'))), /r1\/D-1 supersedes itself/);
  assert.match(errs(runFile(runEntry('r1/D-1').replace('- Why: y\n', ''))), /r1\/D-1: "- Why:" is missing or empty/);
  assert.match(errs(runFile(runEntry('r1/D-1').replace('- Decision: x', '- Decision:'))), /r1\/D-1: "- Decision:" is missing or empty/);
  assert.match(errs(runFile(runEntry('r1/D-1', '- Status: active\n'))), /r1\/D-1: no Status line in decisions\//);
  assert.match(errs(runFile(runEntry('r1/D-1').replace('Ticket: EH-1', 'Ticket: EH-1 · Status: active'))), /r1\/D-1: no Status line in decisions\//);
  assert.equal(errs(runFile(runEntry('r1/D-1'), runEntry('r1/D-2', '- Supersedes: r1/D-1\n'))), '', 'a valid file has no errors');
});

test('module docs: ARCHITECTURE.md is required; DECISIONS.md and decisions/ are both optional', () => {
  const root = mkdtempSync(join(tmpdir(), 'eh-mod-'));
  const put = (f, body) => { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), body); };
  put('docs/a/ARCHITECTURE.md', filledArch());
  put('docs/a/decisions/r1.md', runFile(runEntry('r1/D-1')));
  assert.deepEqual(checkModuleDocs(root, 'docs/a'), [], 'only decisions/');
  put('docs/b/ARCHITECTURE.md', filledArch());
  assert.deepEqual(checkModuleDocs(root, 'docs/b'), [], 'neither DECISIONS.md nor decisions/');
  put('docs/c/DECISIONS.md', oldEntry('D-001'));
  put('docs/c/decisions/r1.md', runFile(runEntry('r1/D-1')));
  assert.match(checkModuleDocs(root, 'docs/c').join('\n'), /docs\/c\/ARCHITECTURE\.md does not exist/);
  put('docs/a/decisions/r2.md', runFile(runEntry('r1/D-5')));
  assert.match(checkModuleDocs(root, 'docs/a').join('\n'), /^docs\/a\/decisions\/r2\.md: r1\/D-5: the run id/m, 'errors from decisions/ are named with the module path');
});

test('decision ids: old D-NNN and new <run-id>/D-n; never the bare D-n inside a new id', () => {
  assert.deepEqual(decisionIds('EH-1/D-1'), ['EH-1/D-1']);
  assert.deepEqual(decisionIds('D-1'), []);
  assert.deepEqual(decisionIds('G-01, AC-2, R-024'), []);
  assert.deepEqual(decisionIds('See D-003 and EH-4721-releves-filters/D-2, then (r1/D-10).'), ['D-003', 'EH-4721-releves-filters/D-2', 'r1/D-10']);
  assert.deepEqual(decisionIds(undefined), []);
  assert.equal(isDecisionId('EH-1/D-1'), true);
  assert.equal(isDecisionId('D-001'), true);
  assert.equal(isDecisionId('D-1'), false);
  assert.equal(isDecisionId('x D-001'), false);
});

test('docs: ARCHITECTURE.md fails on line references and says to use a name; times, ports and comments pass', () => {
  const arch = (line) => checkArchitecture(`${filledArch()}\n${line}\n`);
  for (const bad of ['See foo.tsx:12.', 'In src/a.ts:1-20 the total', 'x.ts:1,5', 'see the blame at #L12', 'the check on line 12', 'lines 10-20 hold the loop']) {
    const errs = arch(bad);
    assert.equal(errs.length, 1, bad);
    assert.match(errs[0], /is a line reference; use a name instead/, bad);
  }
  for (const good of ['`FooPage` in foo.tsx', 'FooPage', 'the nightly job runs at 10:30', 'served on http://localhost:3000/api', 'calls api.example.com:8080', '<!-- was foo.tsx:12 -->', 'the `notes:save` IPC channel']) {
    assert.deepEqual(arch(good), [], good);
  }
  assert.deepEqual(lineRefs('# x\n\nfoo.tsx:12 and src/a.ts:1-20\n'), [{ line: 3, ref: 'foo.tsx:12' }, { line: 3, ref: 'src/a.ts:1-20' }]);
  assert.deepEqual(lineRefs(readFileSync(tpl('ARCHITECTURE.md'), 'utf8')), [], 'the template only names line references inside its comment');
});

test('globs: ** and ! exclusions', () => {
  const main = ['src/main/**', '!src/main/preload.ts'];
  assert.equal(matchesGlobs('src/main/a/b.ts', main), true);
  assert.equal(matchesGlobs('src/main/preload.ts', main), false);
  assert.equal(matchesGlobs('src\\main\\x.ts', main), true);
  assert.equal(matchesGlobs('src/renderer/x.ts', main), false);
  assert.equal(matchesGlobs('a/.env.local', ['**/.env*']), true);
});

test('eslint compare: removed rule, lower severity, lost option are caught', () => {
  const before = { a: ['error'], b: ['error', { paths: [{ name: 'x' }] }], c: 'off', d: [2] };
  const after = { b: ['warn', { paths: [] }], d: ['error'] };
  const p = compareRules(before, after).join('\n');
  assert.match(p, /a: removed/);
  assert.match(p, /b: severity dropped 2 -> 1/);
  assert.match(p, /b: option entry lost/);
  assert.doesNotMatch(p, /^c:|^d:/m);
});

test('rules: every eslint-enforced R-id is named by the preset for each process it applies to', () => {
  const preset = createRequire(import.meta.url)(tpl('eslint-electron-preset.cjs'));
  for (const r of parseRules(readFileSync(tpl('CODING_RULES.md'), 'utf8'))) {
    const m = /^eslint:(\S+)/.exec(r.enforcedBy);
    if (!m || m[1].includes('/')) continue; // plugin rules come from the repo's own config, not the built-in-only preset
    for (const proc of r.applies) assert.match(JSON.stringify(preset[proc]?.[m[1]] ?? null), new RegExp(r.id), `${r.id} ${proc} ${m[1]}`);
  }
});

test('versions and assets', () => {
  assert.equal(atLeast('git version 2.55.0.windows.3', '2.40.0'), true);
  assert.equal(atLeast('v19.9.0', '20.0.0'), false);
  assert.equal(cbmAsset('win32', 'x64'), 'windows-amd64.zip');
  assert.equal(cbmAsset('linux', 'arm64'), 'linux-arm64-portable.tar.gz');
  for (const p of [['win32', 'x64'], ['win32', 'arm64'], ['darwin', 'x64'], ['darwin', 'arm64'], ['linux', 'x64'], ['linux', 'arm64']]) assert.ok(CBM.sha256[cbmAsset(...p)], p.join('/'));
});

test('context report: splits context by phase, counts harness reads, ignores refused transitions', async () => {
  const { mainReport, agentReport } = await import('../scripts/context-report.mjs');
  const root = join(tmpdir(), 'plug');
  const turn = (ctx, content = [], id = `m${ctx}`) => ({ type: 'assistant', message: { id, usage: { input_tokens: ctx, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 10 }, content } });
  const result = (id, content = 'ok', is_error = false) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error }] } });
  const bash = (id, command) => ({ type: 'tool_use', id, name: 'Bash', input: { command } });
  const entries = [
    turn(1000, [bash('a', 'node /p/scripts/state.mjs init --id x')]), result('a'),
    turn(1500, [{ type: 'tool_use', id: 'r', name: 'Read', input: { file_path: join(root, 'skills', 'x.md') } }]), result('r', 'x'.repeat(400)),
    turn(2000, [bash('b', 'node state.mjs transition SETUP')]), result('b', 'refused', true),
    turn(2100, [bash('c', 'node state.mjs transition SETUP')]), result('c'),
    // A heredoc that only mentions state.mjs is not a transition.
    turn(2600, [bash('d', "cat <<'EOF' >> t.mjs\nbash('a', 'node /p/state.mjs transition GRILL')\nEOF")]), result('d'),
  ];
  const r = mainReport(entries, root);
  assert.deepEqual(r.phases.map((p) => [p.name, p.turns, p.end - p.start]), [['(before run)', 1, 0], ['DOCS_CHECK', 3, 1100], ['SETUP', 1, 500]]);
  assert.deepEqual(r.harnessFiles, { 'skills/x.md': 100 });
  assert.equal(r.first, 1000);
  assert.equal(r.peak, 2600);
  const a = agentReport([turn(500, [], 'same'), turn(700, [], 'same'), turn(900)], { agentType: 'eh:eh-implementer' });
  assert.deepEqual([a.type, a.peak, a.output], ['eh:eh-implementer', 900, 20]);
});

test('entry points: every script and hook loads as an entry point without touching an import too early', () => {
  // state.mjs -> evidence.mjs -> check-review.mjs / check-design.mjs -> state.mjs is an import cycle: safe only while no
  // module in it uses an import while loading. Starting each file on its own finds the day one does.
  const root = repo();
  const plugin = join(here, '..');
  const files = [...readdirSync(join(plugin, 'scripts')).map((f) => join(plugin, 'scripts', f)), ...readdirSync(join(plugin, 'hooks')).map((f) => join(plugin, 'hooks', f))].filter((f) => f.endsWith('.mjs'));
  assert.ok(files.length > 20);
  for (const f of files) {
    const r = spawnSync(process.execPath, [f], { cwd: root, input: '', encoding: 'utf8', timeout: 60_000 });
    assert.doesNotMatch(r.stderr, /ReferenceError|before initialization/, f);
  }
});

test('entry points: a script started through a symlinked path runs its CLI; init names the run\'s first phase', (t) => {
  const plugin = join(here, '..');
  const link = join(mkdtempSync(join(tmpdir(), 'eh-link-')), 'plugin');
  try { symlinkSync(plugin, link, process.platform === 'win32' ? 'junction' : 'dir'); } catch (err) {
    if (process.platform === 'win32') { t.skip(`cannot create a symlink here: ${err.message}`); return; }
    throw err;
  }
  const root = repo();
  const cli = (...args) => spawnSync(process.execPath, [join(link, 'scripts', 'state.mjs'), ...args], { cwd: root, encoding: 'utf8' });
  const init = cli('init', '--id', 'pr-1', '--type', 'pr-fix', '--title', 'PR #1');
  assert.equal(init.status, 0, init.stderr);
  assert.equal(init.stdout, 'run pr-1 started at TRIAGE\n');
  assert.equal(init.stderr, '', 'no git noise in a repo without commits');
  assert.equal(cli('get', 'phase').stdout, 'TRIAGE\n');
  const gate = spawnSync(process.execPath, [join(link, 'scripts', 'gate.mjs')], { cwd: repo(), encoding: 'utf8' });
  assert.equal(gate.status, 1, 'never a silent exit 0');
  assert.match(gate.stderr, /gate: no active run/);
  const feature = spawnSync(process.execPath, [join(plugin, 'scripts', 'state.mjs'), 'init', '--id', 'f1', '--type', 'feature', '--title', 'x'], { cwd: repo(), encoding: 'utf8' });
  assert.equal(feature.stdout, 'run f1 started at DOCS_CHECK\n');
});

test('decisions: review findings stay fixed (slash-joined ids, Supersedes in backticks or none, the run\'s modules first)', () => {
  assert.deepEqual(decisionIds('D-003/D-004 and G-01/D-002'), ['D-003', 'D-004', 'D-002']);
  assert.equal(isDecisionId('D-003/D-004'), false);
  // A ticket key that looks like an item id (FE-123, BE-45, AC-7) is a valid run id: its new ids are kept.
  for (const id of ['FE-123/D-1', 'BE-45/D-2', 'AC-7/D-10', 'T-5/D-1']) {
    assert.deepEqual(decisionIds(`see ${id}.`), [id]);
    assert.equal(isDecisionId(id), true, id);
  }
  assert.deepEqual(decisionIds('AC-1/D-002'), ['D-002'], 'an AC next to an old D-NNN is still two ids');
  const fe = parseRunDecisions('## FE-124/D-1 — t\n- Date: 2026-12-01 · Ticket: FE-124\n- Supersedes: FE-123/D-1\n- Decision: a\n- Why: b\n', 'FE-124');
  assert.deepEqual(fe.errors, []);
  assert.deepEqual(fe.entries[0].supersedes, ['FE-123/D-1']);
  const entry = (sup) => `## r1/D-1 — t\n- Date: 2026-12-01 · Ticket: none\n${sup}\n- Decision: a\n- Why: b\n`;
  assert.deepEqual(parseRunDecisions(entry('- Supersedes: `D-003`'), 'r1').entries[0].supersedes, ['D-003']);
  for (const none of ['- Supersedes: none', '- Supersedes: -', '- Supersedes:']) {
    const r = parseRunDecisions(entry(none), 'r1');
    assert.deepEqual([r.errors, r.entries[0].supersedes], [[], []], none);
  }
  assert.match(parseRunDecisions(entry('- Supersedes: the old one'), 'r1').errors.join(), /lists decision ids/);
});

test('docs: line references the review found (permalinks, sentence ends, route files) fail; domain prose and hosts pass', () => {
  for (const bad of ['https://github.com/o/r/blob/main/src/a.tsx#L12', 'See foo.tsx:12.', '[id].tsx:12', 'x.ts:L12', 'in BillingPage.tsx, line 40', 'the guard (line 12)']) {
    assert.equal(lineRefs(bad).length, 1, bad);
  }
  for (const good of ['address line 1', 'invoice lines 1 and 2', 'a one-line 2-step form', 'api.example.com:443', 'process.env.PORT:3000', 'version 1.2.3', 'ratio 16:9']) {
    assert.deepEqual(lineRefs(good), [], good);
  }
});
