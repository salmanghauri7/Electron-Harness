// Rollout and the repo gate command: unknown config keys warn, min_harness_version,
// gate.command. Run: node --test tests/rollout.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync, realpathSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { checkConfig, validateConfig, loadConfig, harnessVersionProblem, gateCommandsOf, replacedChecks } from '../scripts/check-config.mjs';
import { initRun, setKey, loadState } from '../scripts/state.mjs';
import { configHealth } from '../scripts/doctor.mjs';
import { runPaths, pluginVersion } from '../scripts/lib.mjs';
import { runGate } from '../scripts/gate.mjs';
import { lock } from '../scripts/locks.mjs';
import { takeBaseline, detachTypecheck } from '../scripts/baseline.mjs';
import { buildPr } from '../scripts/pr-summary.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const plugin = join(here, '..');
const template = JSON.parse(readFileSync(join(plugin, 'templates', 'eh.config.json'), 'utf8'));
const VERSION = JSON.parse(readFileSync(join(plugin, '.claude-plugin', 'plugin.json'), 'utf8')).version;
const DAY = 24 * 60 * 60 * 1000;
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const commit = (cwd, msg = 'c') => git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', msg);

// A stand-in for Jest: writes the --outputFile report with one passed test per file (or none with "none").
const bin = mkdtempSync(join(tmpdir(), 'eh-bin-'));
writeFileSync(join(bin, 'fake-jest.cjs'), `const a = process.argv.slice(2);
const out = a.find((x) => x.startsWith('--outputFile=')).slice(13).replace(/^"|"$/g, '');
const files = a.slice(1).filter((x) => !x.startsWith('--'));
const testResults = a[0] === 'none' ? [] : files.map((f) => ({ name: f, status: 'passed', assertionResults: [{ status: 'passed', fullName: 'AC-1', title: 'AC-1', ancestorTitles: [] }] }));
require('fs').writeFileSync(out, JSON.stringify({ testResults }));
`);
const fakeJest = (mode = 'pass') => `node "${join(bin, 'fake-jest.cjs')}" ${mode} {files}`;
const node = (body) => `node -e "${body}"`;

// The harness's own checks fail loudly if they run: a test proves a replaced check was not run by its absence.
const loud = {
  lint_files: `${node('process.exit(3)')} {files}`,
  typecheck: node("console.log('src/x.ts(1,2): error TS9: the harness typecheck ran');process.exit(1)"),
  unit_related: `${node("console.log('the harness related tests ran');process.exit(3)")} {files}`,
};

function config(extra = {}, commands = {}) {
  const c = structuredClone(template);
  c.modules = { notes: { paths: ['src/renderer/notes/**'], docs: 'docs/notes' } };
  c.tests = { unit: ['src/**/*.test.ts'], support: ['src/**/__mocks__/**'] };
  Object.assign(c.commands, commands);
  return { ...c, ...extra };
}

function repo(cfg = config()) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'eh-roll-')));
  git(dir, 'init', '-q');
  writeFileSync(join(dir, 'eh.config.json'), JSON.stringify(cfg, null, 2));
  writeFileSync(join(dir, '.gitignore'), '.eh/\n');
  mkdirSync(join(dir, 'src/renderer/notes'), { recursive: true });
  writeFileSync(join(dir, 'src/renderer/notes/total.ts'), 'export const total = 1;\n');
  git(dir, 'add', '.');
  commit(dir, 'init');
  return dir;
}

// A run at GATE: one locked test, a changed source file, an empty baseline.
function gateRun(cfg) {
  const root = repo(cfg);
  initRun(root, { id: 'r1', type: 'fix', title: 't' });
  setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
  const state = loadState(root);
  writeFileSync(join(root, 'src/renderer/notes/total.test.ts'), 'test("AC-1", () => {});\n');
  lock(root, cfg, state);
  writeFileSync(join(root, 'src/renderer/notes/total.ts'), 'export const total = 2;\n');
  writeFileSync(runPaths(root, cfg, state).baseline, JSON.stringify({ files: [], lint: [], typecheck: [], unit: [] }));
  return { root, state };
}

// 1. Unknown keys warn ------------------------------------------------------------------------------------------

test('config: without the new keys nothing changes (no warning, no gate command, nothing replaced, no doctor line)', () => {
  assert.deepEqual(checkConfig(template), { errors: [], warnings: [] });
  assert.deepEqual(gateCommandsOf(template), {});
  assert.deepEqual(replacedChecks(template), []);
  assert.deepEqual(configHealth(template, []), []);
  assert.equal(harnessVersionProblem(template, '0.0.1'), null, 'no min_harness_version: any plugin version runs');
});

test('config: unknown keys at every level are warnings; scripts load the config and carry on', () => {
  const c = config({ newer_key: 1, gate: { command: 'yarn gate', later: true } });
  c.commands.gate_all = 'yarn gate';
  c.limits.review_rounds = 2;
  c.tests.e2e = ['e2e/**'];
  c.modules.notes.owner = 'x';
  const { errors, warnings } = checkConfig(c);
  assert.deepEqual(errors, []);
  for (const k of ['newer_key', 'commands.gate_all', 'limits.review_rounds', 'tests.e2e', 'modules.notes.owner', 'gate.later']) {
    assert.ok(warnings.some((w) => w.startsWith(`${k}: unknown key, ignored (allowed: `)), `${k} in ${warnings.join(' | ')}`);
  }
  const root = repo(c);
  const loaded = loadConfig(root);
  assert.deepEqual(loaded.errors, []);
  assert.equal(loaded.warnings.length, 6);
  const cli = spawnSync(process.execPath, [join(plugin, 'scripts', 'check-config.mjs')], { cwd: root, encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stderr, /6 warning\(s\), not blocking\n {2}- newer_key: unknown key, ignored/);
  assert.match(cli.stdout, /: OK/);
  // Doctor shows each one as a warning with its fix.
  const lines = configHealth(c, loaded.warnings);
  assert.equal(lines.length, 6);
  assert.ok(lines.every((l) => l.level === 'warn' && /\/plugin marketplace update electron-harness/.test(l.fix)));
  // And a run starts.
  assert.equal(initRun(root, { id: 'r1', type: 'fix', title: 't' }).phase, 'DOCS_CHECK');
});

test('config: wrong values on known keys, the new ones included, stay errors', () => {
  const errs = (extra) => validateConfig(config(extra)).join('\n');
  assert.match(errs({ min_harness_version: 7 }), /min_harness_version: must be a version like "0\.2\.0"/);
  assert.match(errs({ min_harness_version: '0.7' }), /min_harness_version: must be a version/);
  assert.match(errs({ gate: 'yarn gate' }), /gate: must be an object/);
  assert.match(errs({ gate: { command: '' } }), /gate\.command: must be a non-empty command/);
  assert.match(errs({ gate: { command: 3 } }), /gate\.command: must be one command \("yarn gate"\) or an object/);
  assert.match(errs({ gate: { command: 'yarn gate {files}' } }), /gate\.command: runs as written, without the \{files\} placeholder/);
  assert.match(errs({ gate: { command: { lint: 'eslint . --fix' } } }), /gate\.command\.lint: must not contain --fix/);
  assert.match(errs({ gate: { command: { unit: '' } } }), /gate\.command\.unit: must be a non-empty command/);
  const typo = checkConfig(config({ gate: { command: { types: 'yarn gate:types' } } }));
  assert.match(typo.errors.join(), /gate\.command: name at least one of lint, typecheck, unit/);
  assert.match(typo.warnings.join(), /gate\.command\.types: unknown key, ignored/);
  assert.match(errs({ limits: 'three' }), /limits: required object/);
  assert.deepEqual(validateConfig(config({ min_harness_version: '0.7.0', gate: { command: { lint: 'yarn gate:lint', typecheck: 'yarn gate:types', unit: 'yarn gate:test' } } })), []);
});

// 2. min_harness_version ----------------------------------------------------------------------------------------

test('min_harness_version: an older plugin refuses to start a run with one line naming both versions and the update', () => {
  assert.equal(pluginVersion(), VERSION);
  const line = harnessVersionProblem({ min_harness_version: '0.8.0' }, '0.7.0');
  assert.equal(line, 'eh.config.json needs harness 0.8.0 or newer; this plugin is 0.7.0. Update it: /plugin marketplace update electron-harness, then claude plugin update eh@electron-harness in a terminal, then restart Claude Code.');
  assert.equal(harnessVersionProblem({ min_harness_version: '0.7.0' }, '0.7.0'), null);
  assert.equal(harnessVersionProblem({ min_harness_version: '0.7.0' }, '0.10.0'), null, 'compared as numbers, not text');
  assert.equal(harnessVersionProblem({ min_harness_version: '1.0.0' }, '0.10.0') !== null, true);

  const root = repo(config({ min_harness_version: '99.0.0' }));
  assert.throws(() => initRun(root, { id: 'r1', type: 'fix', title: 't' }), new RegExp(`needs harness 99\\.0\\.0 or newer; this plugin is ${VERSION.replace(/\./g, '\\.')}\\. Update it: /plugin marketplace update electron-harness, then claude plugin update eh@electron-harness in a terminal`));
  assert.equal(existsSync(join(root, '.eh')), false, 'nothing written');
  const cli = spawnSync(process.execPath, [join(plugin, 'scripts', 'check-config.mjs')], { cwd: root, encoding: 'utf8' });
  assert.equal(cli.status, 1, '/eh:start and /eh:pr-fix stop at their first step');
  assert.match(cli.stderr, /needs harness 99\.0\.0 or newer/);
  const doc = configHealth(loadConfig(root).config, []);
  assert.deepEqual(doc.map((l) => l.level), ['fail']);
  assert.match(doc[0].detail, /needs harness 99\.0\.0/);

  const ok = repo(config({ min_harness_version: VERSION }));
  assert.equal(initRun(ok, { id: 'r1', type: 'fix', title: 't' }).phase, 'DOCS_CHECK');
  assert.deepEqual(configHealth(loadConfig(ok).config, []).map((l) => [l.level, l.name]), [['ok', `harness ${VERSION} (eh.config.json needs ${VERSION} or newer)`]]);
});

// 3. gate.command -----------------------------------------------------------------------------------------------

test('gate: without gate.command the result has the same checks and no gate_command record', async () => {
  const cfg = config({}, { typecheck: node('0'), unit_related: fakeJest(), unit_files: fakeJest() });
  delete cfg.commands.lint; delete cfg.commands.lint_files;
  const { root, state } = gateRun(cfg);
  const r = await runGate(root, cfg, state);
  assert.equal(r.pass, true, JSON.stringify(r.new_failures));
  assert.deepEqual(Object.keys(r.checks), ['locks', 'lint', 'typecheck', 'unit']);
  assert.deepEqual(Object.keys(r.ms), ['total', 'lint', 'typecheck', 'unit']);
  assert.equal('gate_command' in r, false);
});

test('gate: one gate.command replaces lint, typecheck and tests; it records command and exit code; locks and locked tests stay', async () => {
  const pass = node("console.log('lint ok');console.log('types ok');process.exit(0)");
  const cfg = config({ gate: { command: pass } }, { ...loud, unit_files: fakeJest() });
  const { root, state } = gateRun(cfg);
  const r = await runGate(root, cfg, state);
  assert.equal(r.pass, true, JSON.stringify(r.new_failures));
  assert.deepEqual(r.checks, { locks: 'ok', repo_gate: 'ok', locked_tests: 'ok' }, 'the harness lint, typecheck and related tests did not run');
  assert.deepEqual(r.gate_command, { repo_gate: { command: pass, exit: 0, ms: r.gate_command.repo_gate.ms, log: '.eh/runs/r1/gate-r0-repo_gate.log' } });
  assert.match(readFileSync(join(root, r.gate_command.repo_gate.log), 'utf8'), /lint ok\ntypes ok/);
  assert.equal(r.unit_counts.related_passed, 0);
  assert.equal(r.unit_counts.files_passed, 1, 'the locked test file ran');
  assert.match(buildPr(root, cfg, loadState(root)), /Repo gate \(gate\.command\): repo_gate `node -e .*` exit 0\./);

  // Exit 1: new failures, with the output's tail. Exit 2: could not run. Both fail the gate.
  for (const [code, what] of [[1, 'found new failures'], [2, 'could not run']]) {
    const c = config({ gate: { command: node(`console.log('src/a.ts:3 no-unused-vars');process.exit(${code})`) } }, { ...loud, unit_files: fakeJest() });
    const g = await runGate(root, c, state);
    assert.equal(g.pass, false);
    assert.equal(g.checks.repo_gate, 'fail');
    assert.equal(g.gate_command.repo_gate.exit, code);
    assert.deepEqual(g.new_failures.map((f) => f.check), ['repo_gate']);
    assert.equal(g.new_failures[0].fp, `${c.gate.command} exited with ${code} (${what}); full output in .eh/runs/r1/gate-r0-repo_gate.log\nsrc/a.ts:3 no-unused-vars`);
  }
  // A command ended by a signal (an out-of-memory kill) could not run; it is not "found new failures".
  // Windows has no signals: a killed process there just exits with a code, so this part is POSIX only.
  if (process.platform !== 'win32') {
    const killed = config({ gate: { command: node("process.kill(process.pid,'SIGKILL')") } }, { ...loud, unit_files: fakeJest() });
    const k = await runGate(root, killed, state);
    assert.equal(k.gate_command.repo_gate.exit, 137);
    assert.match(k.new_failures[0].fp, /exited with 137 \(could not run\)/);
  }
  const missing = config({ gate: { command: 'eh-no-such-command-xyz' } }, { ...loud, unit_files: fakeJest() });
  const m = await runGate(root, missing, state);
  assert.equal(m.pass, false, 'a command that does not exist is never a pass');
  assert.match(m.new_failures[0].fp, /exited with 127 \(could not run\)/);

  // The lock check stays: a changed locked test fails even when the repo gate passes.
  writeFileSync(join(root, 'src/renderer/notes/total.test.ts'), 'test("AC-1", () => { expect(1).toBe(1); });\n');
  const locked = await runGate(root, cfg, state);
  assert.equal(locked.checks.repo_gate, 'ok');
  assert.equal(locked.checks.locks, 'fail');
  assert.deepEqual(locked.new_failures, [{ check: 'locks', fp: 'changed: src/renderer/notes/total.test.ts' }]);
});

test('gate: a locked test file that reports no test still fails when the repo gate runs the tests', async () => {
  const cfg = config({ gate: { command: { unit: node('process.exit(0)') } } }, { ...loud, lint_files: `${node('process.exit(0)')} {files}`, typecheck: node('0'), unit_files: fakeJest('none') });
  const { root, state } = gateRun(cfg);
  const r = await runGate(root, cfg, state);
  assert.deepEqual(r.checks, { locks: 'ok', lint: 'ok', typecheck: 'ok', unit: 'ok', locked_tests: 'fail' });
  assert.match(r.new_failures[0].fp, /total\.test\.ts::<no test ran>/);
  assert.equal(r.new_failures[0].check, 'locked_tests');
});

test('gate: an object gate.command replaces only the checks it names; the rest stay the harness\'s own', async () => {
  const types = node("console.log('types: 1 new error');process.exit(1)");
  const cfg = config({ gate: { command: { typecheck: types } } }, { lint_files: `${node('process.exit(0)')} {files}`, typecheck: loud.typecheck, unit_related: fakeJest(), unit_files: fakeJest() });
  const { root, state } = gateRun(cfg);
  const r = await runGate(root, cfg, state);
  assert.deepEqual(r.checks, { locks: 'ok', lint: 'ok', typecheck: 'fail', unit: 'ok' }, 'no locked_tests: the harness still runs the tests itself');
  assert.deepEqual(Object.keys(r.gate_command), ['typecheck']);
  assert.match(r.new_failures[0].fp, /^node -e .* exited with 1 \(found new failures\).*\ntypes: 1 new error$/s);
  assert.equal(r.unit_counts.files_passed, 1);
});

test('gate: in a JS repo (no typecheck command) an object gate.command still reports the typecheck as skipped, not ok', async () => {
  const cfg = config({ gate: { command: { lint: node('process.exit(0)') } } }, { unit_related: fakeJest(), unit_files: fakeJest() });
  delete cfg.commands.typecheck;
  const { root, state } = gateRun(cfg);
  const r = await runGate(root, cfg, state);
  assert.equal(r.checks.typecheck, 'skipped');
  assert.equal(r.checks.lint, 'ok');
  assert.equal(r.pass, true, JSON.stringify(r.new_failures));
});

test('baseline: a check the repo gate decides is not taken; without gate.command the baseline is unchanged', async () => {
  const design = '## Detailed Implementation Plan\n#### 1. `src/renderer/notes/total.ts` (Modify)\n';
  const start = (cfg) => {
    const root = repo(cfg);
    initRun(root, { id: 'r1', type: 'fix', title: 't' });
    setKey(root, 'modules', { primary: 'notes', others: [], new: [] });
    mkdirSync(join(root, 'docs/notes/designs'), { recursive: true });
    writeFileSync(join(root, 'docs/notes/designs/r1.md'), design);
    return { root, state: loadState(root) };
  };
  const all = config({ gate: { command: 'yarn gate' } }, loud);
  const a = start(all);
  detachTypecheck(a.root, all, a.state);
  assert.equal(JSON.parse(readFileSync(join(runPaths(a.root, all, a.state).run, 'baseline-typecheck.json'), 'utf8')).status, 'done', 'no background typecheck started');
  const said = spawnSync(process.execPath, [join(plugin, 'scripts', 'baseline.mjs'), 'typecheck', '--detach'], { cwd: a.root, encoding: 'utf8' });
  assert.equal(said.status, 0, said.stderr);
  assert.equal(said.stdout, 'baseline typecheck: not taken, the repo\'s gate.command decides the typecheck\n', 'SETUP does not claim a background typecheck');
  const b = await takeBaseline(a.root, all, a.state);
  assert.deepEqual([b.lint, b.typecheck, b.unit], [[], [], []], 'the loud harness commands did not run');
  assert.deepEqual(b.replaced_by_gate_command, ['lint', 'typecheck', 'unit']);

  const plain = config({}, { lint_files: `${node('process.exit(0)')} {files}`, typecheck: node("console.log('src/a.ts(1,2): error TS1: boom');process.exit(1)"), unit_related: `${node('0')} {files}` });
  const p = start(plain);
  const pb = await takeBaseline(p.root, plain, p.state);
  assert.deepEqual(pb.typecheck, ['src/a.ts|TS1|boom']);
  assert.equal('replaced_by_gate_command' in pb, false);
});
