// The gate's changed-lines rule: which lines a run changed (git diff -U0), the typecheck of only the changed files
// through the repo's TypeScript (tsc-changed.mjs) and its fallbacks, and check-changed.mjs for the implementer.
// Run: node --test tests/changed-lines.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync, renameSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { changedLines, onChangedLine } from '../scripts/lib.mjs';
import { tscArgs, typecheck } from '../scripts/checks.mjs';
import { changesOf, typecheckChanged } from '../scripts/gate.mjs';
import { initRun } from '../scripts/state.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const plugin = join(here, '..');
const template = JSON.parse(readFileSync(join(plugin, 'templates', 'eh.config.json'), 'utf8'));

function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), 'eh-lines-'));
  const g = (...a) => execFileSync('git', a, { cwd: dir });
  g('init', '-q');
  writeFileSync(join(dir, '.gitignore'), '.eh/\nnode_modules/\n');
  for (const [f, body] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), body); }
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  return { dir, head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim() };
}

test('changedLines: changed and added lines by their line number now; new file all; deletions, renames and .eh/ have none', () => {
  const { dir, head } = repo({
    'src/a.ts': 'one\ntwo\nthree\n',
    'src/my file.ts': 'a\nb\n',
    'src/plus.ts': 'x\n',
    'src/cut.ts': 'keep\ndrop\nkeep2\n',
    'src/old-name.ts': 'same\n',
    'src/gone.ts': 'bye\n',
  });
  writeFileSync(join(dir, 'src/a.ts'), 'one\nTWO\nthree\nfour\n'); // line 2 changed, line 4 added
  writeFileSync(join(dir, 'src/my file.ts'), 'a\nB\n'); // a path with a space: git ends its +++ line with a tab
  writeFileSync(join(dir, 'src/plus.ts'), '++ looks like a file header\n'); // an added line that prints as "+++ ..."
  writeFileSync(join(dir, 'src/cut.ts'), 'keep\nkeep2\n'); // a line deleted, none added
  renameSync(join(dir, 'src/old-name.ts'), join(dir, 'src/new-name.ts')); // moved, content unchanged: left out
  execFileSync('git', ['add', '-A', 'src/old-name.ts', 'src/new-name.ts'], { cwd: dir });
  rmSync(join(dir, 'src/gone.ts'));
  writeFileSync(join(dir, 'src/brand-new.ts'), 'all\nof\nit\n');
  mkdirSync(join(dir, '.eh'), { recursive: true });
  writeFileSync(join(dir, '.eh/x.ts'), 'harness file\n');

  const lines = changedLines(dir, head);
  const show = Object.fromEntries([...lines].map(([f, s]) => [f, s === 'all' ? 'all' : [...s].sort((x, y) => x - y)]));
  assert.deepEqual(show, {
    'src/a.ts': [2, 4],
    'src/my file.ts': [2],
    'src/plus.ts': [1],
    'src/cut.ts': [],
    'src/brand-new.ts': 'all',
  });
  assert.equal(onChangedLine(lines, 'src/a.ts', 2), true);
  assert.equal(onChangedLine(lines, 'src/a.ts', 3), false, 'an unchanged line of a changed file');
  assert.equal(onChangedLine(lines, 'src/brand-new.ts', 99), true);
  assert.equal(onChangedLine(lines, 'src/untouched.ts', 1), false);
  assert.equal(onChangedLine(lines, 'src/a.ts', null), true, 'an error without a line counts when the file has changed lines');
  assert.equal(onChangedLine(lines, 'src/cut.ts', null), false);
});

test('changedLines: lines already committed on the branch count too (diff against the base commit, not HEAD)', () => {
  const { dir, head } = repo({ 'src/a.ts': 'one\ntwo\n' });
  writeFileSync(join(dir, 'src/a.ts'), 'ONE\ntwo\n');
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'wip'], { cwd: dir });
  writeFileSync(join(dir, 'src/a.ts'), 'ONE\nTWO\n');
  assert.deepEqual([...changedLines(dir, head).get('src/a.ts')].sort(), [1, 2]);
});

test('tscArgs: a plain tsc run gives its arguments; anything else runs as written', () => {
  assert.deepEqual(tscArgs('npx tsc --noEmit'), ['--noEmit']);
  assert.deepEqual(tscArgs('tsc -p "tsconfig.app.json" --noEmit'), ['-p', 'tsconfig.app.json', '--noEmit']);
  assert.deepEqual(tscArgs('yarn tsc --noEmit --pretty false'), ['--noEmit', '--pretty', 'false']);
  assert.deepEqual(tscArgs('pnpm exec tsc'), []);
  assert.deepEqual(tscArgs('node_modules/.bin/tsc --noEmit'), ['--noEmit']);
  for (const other of ['yarn typecheck', 'npm run types', 'vue-tsc --noEmit', 'npx tsc --noEmit && echo done', 'tsc --noEmit | tee x', 'npx tscx', undefined]) assert.equal(tscArgs(other), null, String(other));
});

// A stand-in for the repo's typescript package: the parts tsc-changed.mjs uses. Every line holding BAD is an error.
// It logs which files it was asked to check, to prove only the changed ones were.
function fakeTypescript(dir, { refs = false, crash = false } = {}) {
  const pkg = join(dir, 'node_modules', 'typescript');
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'typescript', main: 'index.js' }));
  writeFileSync(join(pkg, 'index.js'), `
const fs = require('fs'); const path = require('path');
const norm = (p) => path.resolve(p).toLowerCase();
exports.sys = { fileExists: fs.existsSync, readFile: (p) => fs.readFileSync(p, 'utf8') };
exports.DiagnosticCategory = { Error: 1, Warning: 0 };
exports.flattenDiagnosticMessageText = (m) => (typeof m === 'string' ? m : m.messageText);
exports.findConfigFile = (dir, exists) => (exists(path.join(dir, 'tsconfig.json')) ? path.join(dir, 'tsconfig.json') : undefined);
exports.parseCommandLine = (args) => {
  const options = {}; const fileNames = []; const errors = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-p' || a === '--project') options.project = args[++i];
    else if (a === '-b' || a === '--build') errors.push({ messageText: "Option 'build' must be the first command line argument." });
    else if (a.startsWith('-')) options[a.replace(/^-+/, '')] = true;
    else fileNames.push(a);
  }
  return { options, fileNames, errors };
};
const sourceFile = (f) => {
  const text = fs.readFileSync(f, 'utf8');
  const starts = [0]; for (let i = 0; i < text.length; i++) if (text[i] === '\\n') starts.push(i + 1);
  return { fileName: f.replace(/\\\\/g, '/'), text, isDeclarationFile: false, getLineAndCharacterOfPosition: (pos) => { let l = 0; while (l + 1 < starts.length && starts[l + 1] <= pos) l++; return { line: l, character: pos - starts[l] }; } };
};
// tsconfig problems: an unknown key "bogus" is an error on its line; an "extends" that does not exist has no place.
exports.getParsedCommandLineOfConfigFile = (p, overrides) => {
  const cfg = JSON.parse(fs.readFileSync(p, 'utf8'));
  const errors = [];
  if ('bogus' in cfg) { const file = sourceFile(p); errors.push({ file, start: file.text.indexOf('"bogus"'), code: 5023, category: 1, messageText: "Unknown compiler option 'bogus'." }); }
  if (cfg.extends && !fs.existsSync(path.resolve(path.dirname(p), cfg.extends))) errors.push({ file: undefined, start: undefined, code: 5083, category: 1, messageText: 'Cannot read file ' + cfg.extends + '.' });
  return { fileNames: (cfg.files || []).map((f) => path.resolve(path.dirname(p), f)), options: { ...(cfg.compilerOptions || {}), ...overrides }, errors, projectReferences: ${refs ? "[{ path: 'x' }]" : 'cfg.references'} };
};
// Every BAD is a semantic error; with declaration on, every DECL in an otherwise clean file is a declaration error.
exports.createProgram = ({ rootNames, options }) => {
  ${crash ? "throw new Error('out of memory, pretend');" : ''}
  const files = new Map(rootNames.map((f) => [norm(f), f]));
  const find = (s, word, code, messageText) => { const out = []; let at = s.text.indexOf(word); while (at >= 0) { out.push({ file: s, start: at, code, category: 1, messageText }); at = s.text.indexOf(word, at + 1); } return out; };
  return {
    getSourceFile: (f) => (files.has(norm(f)) ? sourceFile(files.get(norm(f))) : undefined),
    getOptionsDiagnostics: () => [],
    getGlobalDiagnostics: () => [],
    getSyntacticDiagnostics: () => [],
    getSemanticDiagnostics: (s) => {
      fs.appendFileSync(path.join(${JSON.stringify(dir)}, 'checked.log'), s.fileName + '\\n');
      return find(s, 'BAD', 2322, 'BAD is not allowed');
    },
    getDeclarationDiagnostics: (s) => (options.declaration ? find(s, 'DECL', 4094, 'DECL needs a type') : []),
  };
};
`);
}

function tsRepo() {
  const r = repo({
    'tsconfig.json': JSON.stringify({ files: ['src/a.ts', 'src/b.ts', 'src/untouched.ts'] }),
    'src/a.ts': 'const x = BAD; // old error, line 1\nconst y = 1;\n',
    'src/b.ts': 'export {};\n',
    'src/untouched.ts': 'const z = BAD;\n',
  });
  writeFileSync(join(r.dir, 'src/a.ts'), 'const x = BAD; // old error, line 1\nconst y = BAD; // new, line 2\n');
  writeFileSync(join(r.dir, 'src/b.ts'), 'export const b = 1;\n');
  writeFileSync(join(r.dir, 'src/outside.ts'), 'const q = BAD;\n'); // new, but not in the tsconfig
  return r;
}
const tsConfig = (typecheckCmd) => ({ ...template, commands: { ...template.commands, typecheck: typecheckCmd } });

test('typecheck: a plain tsc command checks only the changed files through the repo TypeScript; errors keep their line', async () => {
  const { dir, head } = tsRepo();
  fakeTypescript(dir);
  const changes = changesOf(dir, head);
  const tc = await typecheck(dir, tsConfig('node_modules/.bin/tsc --noEmit'), changes.files);
  assert.equal(tc.mode, 'files');
  assert.deepEqual(tc.crashes, []);
  assert.deepEqual(tc.errors.map((e) => e.fp).sort(), ['src/a.ts:1|TS2322|BAD is not allowed', 'src/a.ts:2|TS2322|BAD is not allowed']);
  assert.deepEqual(tc.not_in_program, ['src/outside.ts'], 'a file outside the tsconfig is not checked, as tsc would not');
  assert.deepEqual(readFileSync(join(dir, 'checked.log'), 'utf8').trim().split('\n').map((f) => f.split('/').slice(-2).join('/')).sort(), ['src/a.ts', 'src/b.ts'], 'untouched.ts was loaded, never checked');

  const r = await typecheckChanged(dir, tsConfig('node_modules/.bin/tsc --noEmit'), changes);
  assert.deepEqual(r.fps, ['src/a.ts:2|TS2322|BAD is not allowed'], 'the old error on the unchanged line 1 is not the run\'s');
  assert.deepEqual(r.scope, { mode: 'files', unchanged_lines: 1, files: 2, not_in_program: ['src/outside.ts'] });
});

test('typecheck: without the typescript package, with project references, or another command, the command runs as written', async () => {
  const out = "console.log('src/a.ts(2,11): error TS2322: from the command');console.log('src/untouched.ts(1,11): error TS2322: elsewhere');process.exit(1)";
  const cmd = `node -e "${out}"`;
  const viaTsc = 'node_modules/.bin/tsc --noEmit';

  const noTs = tsRepo();
  let r = await typecheckChanged(noTs.dir, tsConfig(viaTsc), changesOf(noTs.dir, noTs.head));
  assert.equal(r.scope.mode, 'command');
  assert.equal(r.scope.why_command, 'typescript is not installed in the repo');
  assert.equal(r.fps.length, 1, 'there is no tsc here: the command fails without parseable errors');
  assert.match(r.fps[0], /^typecheck-failed\|/);

  const refs = tsRepo();
  fakeTypescript(refs.dir, { refs: true });
  r = await typecheckChanged(refs.dir, tsConfig(viaTsc), changesOf(refs.dir, refs.head));
  assert.equal(r.scope.why_command, 'the tsconfig uses project references');

  const script = tsRepo();
  fakeTypescript(script.dir);
  r = await typecheckChanged(script.dir, tsConfig(cmd), changesOf(script.dir, script.head));
  assert.equal(r.scope.mode, 'command');
  assert.deepEqual(r.fps, ['src/a.ts:2|TS2322|from the command'], 'filtered to changed lines; untouched.ts is not the run\'s');
  assert.equal(existsSync(join(script.dir, 'checked.log')), false, 'the repo TypeScript was not used');
});

test('typecheck: a TypeScript that crashes is "could not run", never a pass; no changed source is nothing to check', async () => {
  const { dir, head } = tsRepo();
  fakeTypescript(dir, { crash: true });
  const r = await typecheckChanged(dir, tsConfig('node_modules/.bin/tsc --noEmit'), changesOf(dir, head));
  assert.equal(r.fps.length, 1);
  assert.match(r.fps[0], /^typecheck-crash\|.*out of memory, pretend/s);

  const clean = repo({ 'tsconfig.json': '{"files":[]}', 'README.md': 'x\n' });
  writeFileSync(join(clean.dir, 'README.md'), 'y\n');
  const none = await typecheck(clean.dir, tsConfig('node_modules/.bin/tsc --noEmit'), changesOf(clean.dir, clean.head).files);
  assert.deepEqual(none, { errors: [], crashes: [], ms: 0, mode: 'none' });
});

test('check-changed.mjs: the implementer gets the gate\'s typecheck verdict, and nothing is written to the run', () => {
  const { dir } = repo({
    'eh.config.json': JSON.stringify(tsConfig('node_modules/.bin/tsc --noEmit'), null, 2),
    'tsconfig.json': JSON.stringify({ files: ['src/a.ts'] }),
    'src/a.ts': 'const x = BAD;\nconst y = 1;\n',
  });
  fakeTypescript(dir);
  initRun(dir, { id: 'r1', type: 'fix', title: 't' });
  const before = execFileSync('git', ['status', '--porcelain', '--ignored'], { cwd: dir, encoding: 'utf8' });
  const run = () => spawnSync(process.execPath, [join(plugin, 'scripts', 'check-changed.mjs')], { cwd: dir, encoding: 'utf8' });
  let r = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /typecheck: clean on the lines this run changed .*0 on other lines/, 'nothing changed yet');
  writeFileSync(join(dir, 'src/a.ts'), 'const x = BAD;\nconst y = BAD;\n');
  r = run();
  assert.equal(r.status, 1);
  assert.match(r.stdout, /1 error\(s\) on lines this run changed.*1 on other lines not checked\)\n {2}src\/a\.ts:2\|TS2322\|BAD is not allowed\n$/s);
  const after = execFileSync('git', ['status', '--porcelain', '--ignored'], { cwd: dir, encoding: 'utf8' });
  assert.deepEqual(after.split('\n').filter((l) => !l.includes('src/a.ts') && !l.includes('checked.log')), before.split('\n'), 'no new file anywhere but the fake TypeScript\'s own log');
});

// Regressions the code review found in the first version of this change: one test each.

test('typecheck: another checker (vue-tsc) runs when only .vue files changed, and keeps the error on the changed line', async () => {
  const { dir, head } = repo({ 'src/App.vue': '<script setup lang="ts">\nconst a = 1;\n</script>\n' });
  writeFileSync(join(dir, 'src/App.vue'), '<script setup lang="ts">\nconst a = 1;\nconst n: number = "x";\n</script>\n');
  const cmd = `node -e "console.log('src/App.vue(3,7): error TS2322: Type string is not assignable to type number.');process.exit(2)"`;
  const r = await typecheckChanged(dir, tsConfig(cmd), changesOf(dir, head));
  assert.equal(r.scope.mode, 'command');
  assert.deepEqual(r.fps, ['src/App.vue:3|TS2322|Type string is not assignable to type number.']);
});

test('typecheck: a command run from a package folder or with a workspace prefix still lands on the changed file', async () => {
  const { dir, head } = repo({ 'packages/web/src/a.ts': 'export const a = 1;\n', 'packages/api/src/b.ts': 'export const b = 1;\n', 'packages/api/src/a.ts': 'export const c = 1;\n' });
  writeFileSync(join(dir, 'packages/web/src/a.ts'), 'export const a = 1;\nexport const bad: number = "x";\n');
  const say = (lines) => `node -e "${lines.map((l) => `console.log('${l}')`).join(';')};process.exit(2)"`;
  // cwd-relative (yarn workspace / cd app && tsc), and turbo / pnpm -r prefixes.
  for (const line of ['src/a.ts(2,14): error TS2322: bad', 'web:typecheck: src/a.ts(2,14): error TS2322: bad', 'packages/web typecheck: src/a.ts(2,14): error TS2322: bad']) {
    const r = await typecheckChanged(dir, tsConfig(say([line])), changesOf(dir, head));
    assert.deepEqual(r.fps, ['packages/web/src/a.ts:2|TS2322|bad'], line);
  }
  // Two changed files end with the printed path: no guess, the gate says so and fails.
  writeFileSync(join(dir, 'packages/api/src/a.ts'), 'export const c = 2;\n');
  const r = await typecheckChanged(dir, tsConfig(say(['src/a.ts(2,14): error TS2322: bad'])), changesOf(dir, head));
  assert.equal(r.fps.length, 1);
  assert.match(r.fps[0], /^typecheck-unplaced\|.*matches several changed files: packages\/api\/src\/a\.ts, packages\/web\/src\/a\.ts/);
  // An error in a file the run never touched is still not the run's.
  const other = await typecheckChanged(dir, tsConfig(say(['src/b.ts(1,1): error TS2322: elsewhere'])), changesOf(dir, head));
  assert.deepEqual(other.fps, []);
});

test('typecheck (files mode): declaration errors count when declarations are on, as tsc --noEmit reports them', async () => {
  const { dir, head } = repo({ 'tsconfig.json': JSON.stringify({ compilerOptions: { declaration: true }, files: ['src/a.ts'] }), 'src/a.ts': 'export const a = 1;\n' });
  fakeTypescript(dir);
  writeFileSync(join(dir, 'src/a.ts'), 'export const a = 1;\nexport const d = DECL;\n');
  const r = await typecheckChanged(dir, tsConfig('node_modules/.bin/tsc --noEmit'), changesOf(dir, head));
  assert.deepEqual(r.fps, ['src/a.ts:2|TS4094|DECL needs a type']);
});

test('typecheck (files mode): a tsconfig error on a changed line counts; a project problem without a place is "could not run"', async () => {
  const cfg = { files: ['src/a.ts'] };
  const { dir, head } = repo({ 'tsconfig.json': JSON.stringify(cfg), 'src/a.ts': 'export const a = 1;\n' });
  fakeTypescript(dir);
  writeFileSync(join(dir, 'tsconfig.json'), '{\n  "files": ["src/a.ts"],\n  "bogus": true\n}\n');
  let r = await typecheckChanged(dir, tsConfig('node_modules/.bin/tsc --noEmit'), changesOf(dir, head));
  assert.deepEqual(r.fps, ["tsconfig.json:3|TS5023|Unknown compiler option 'bogus'."], 'only tsconfig.json changed, and it is checked');
  writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ ...cfg, extends: './bse.json' }));
  r = await typecheckChanged(dir, tsConfig('node_modules/.bin/tsc --noEmit'), changesOf(dir, head));
  assert.equal(r.fps.length, 1);
  assert.match(r.fps[0], /^typecheck-crash\|TypeScript reports a project problem: TS5083 Cannot read file \.\/bse\.json/);
});

test('typecheck (files mode): an error is reported under git\'s path when TypeScript sees another casing', { skip: process.platform === 'linux' && 'needs a case-insensitive file system' }, async () => {
  const { dir, head } = repo({ 'tsconfig.json': JSON.stringify({ files: ['src/Form.ts'] }), 'src/form.ts': 'export const a = 1;\n' });
  fakeTypescript(dir);
  writeFileSync(join(dir, 'src/form.ts'), 'export const a = 1;\nexport const b = BAD;\n');
  const r = await typecheckChanged(dir, tsConfig('node_modules/.bin/tsc --noEmit'), changesOf(dir, head));
  assert.deepEqual(r.fps, ['src/form.ts:2|TS2322|BAD is not allowed']);
});

test('changedLines: a source file .gitattributes marks -diff still has its changed lines', () => {
  const { dir, head } = repo({ '.gitattributes': 'src/gen/** -diff\n', 'src/gen/api.ts': 'one\ntwo\n', 'assets/logo.png': 'not really a png\n', 'src/plain.ts': 'x\n' });
  writeFileSync(join(dir, 'src/gen/api.ts'), 'one\ntwo\nthree\n');
  writeFileSync(join(dir, 'assets/logo.png'), Buffer.from([0, 1, 2, 3, 0, 255]));
  writeFileSync(join(dir, 'src/plain.ts'), 'y\n');
  const lines = changedLines(dir, head);
  assert.deepEqual([...lines.get('src/gen/api.ts')], [3]);
  assert.deepEqual([...lines.get('src/plain.ts')], [1]);
  assert.equal(lines.has('assets/logo.png'), false, 'a real binary that is not source is not diffed as text');
});
