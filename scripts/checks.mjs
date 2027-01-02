// Shared lint / typecheck / unit runners for the gate.
// Lint and typecheck errors come back with their file and line, so the gate can keep the ones on lines the run
// changed. Each also gets a readable fingerprint string (fp) for the gate report.
import { existsSync, readFileSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, isAbsolute, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCmdAsync, chunkFiles, quoteFiles, rel, matchesGlobs, mdSection, runPaths } from './lib.mjs';

export const LINTABLE = /\.(c|m)?(j|t)sx?$/;
const ANSI = /\x1b\[[0-9;]*m/g;
const tail = (s, n = 15) => s.replace(ANSI, '').trim().split(/\r?\n/).slice(-n).join('\n');

function tmpFile(name) {
  const dir = mkdtempSync(join(tmpdir(), 'eh-'));
  return { path: join(dir, name), done: () => rmSync(dir, { recursive: true, force: true }) };
}
const readJsonIf = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };
const relPath = (root, p) => rel(root, isAbsolute(p) ? p : join(root, p));
const error = (file, line, what) => ({ file, line, fp: `${file}${line == null ? '' : `:${line}`}|${what}` });

function lintJsonToErrors(root, json) {
  const out = [];
  for (const f of json) for (const m of f.messages ?? []) if (m.severity === 2) out.push(error(relPath(root, f.filePath), m.line ?? null, `${m.ruleId ?? 'parse'}|${m.message}`));
  return out;
}

export const hasLint = (config) => Boolean(config.commands.lint_files);

// ESLint on files. Returns { errors: [{ file, line, fp }], crashes, ms, skipped }. Skips when the repo has no ESLint
// (no lint_files).
export async function lint(root, config, files) {
  const out = { errors: [], crashes: [], ms: 0, skipped: !hasLint(config) };
  if (out.skipped) return out;
  for (const batch of chunkFiles(files.filter((f) => LINTABLE.test(f) && existsSync(join(root, f))))) {
    const t = tmpFile('lint.json');
    const r = await runCmdAsync(`${config.commands.lint_files.replace('{files}', quoteFiles(batch))} --format json --output-file "${t.path}"`, root);
    out.ms += r.ms;
    const json = readJsonIf(t.path);
    t.done();
    if (json) out.errors.push(...lintJsonToErrors(root, json));
    else if (r.code !== 0) out.crashes.push(`lint-crash|${batch[0]}|${tail(r.out, 3)}`);
  }
  return out;
}

export const hasTypecheck = (config) => Boolean(config.commands.typecheck);

// The tsc arguments of a typecheck command that is a plain tsc run (`tsc ...`, `npx tsc ...`, `yarn tsc ...`,
// `pnpm exec tsc ...`, `node_modules/.bin/tsc ...`), else null: a package script, another checker (vue-tsc), or a
// command with shell operators keeps running as written.
export function tscArgs(cmd) {
  const m = /^\s*(?:npx\s+(?:(?:--no-install|--yes|-y)\s+)*|yarn\s+(?:run\s+)?|pnpm\s+(?:exec\s+)?|bunx\s+|(?:\.[\\/])?node_modules[\\/]\.bin[\\/])?tsc(?:\.cmd)?(?=\s|$)(.*)$/.exec(cmd ?? '');
  if (!m || /[&|;<>`$()]/.test(m[1])) return null;
  return [...m[1].matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((x) => x[1] ?? x[2] ?? x[3]);
}

const TSC_WORKER = join(dirname(fileURLToPath(import.meta.url)), 'tsc-changed.mjs');
const TSC_HEAP_MB = 4096; // a large project's program does not fit Node's default heap

// tsc output lines: "file(1,2): error TS123: msg" and pretty "file:1:2 - error TS123: msg".
function tscOutputToErrors(root, out) {
  const errors = [];
  for (const line of out.replace(ANSI, '').split(/\r?\n/)) {
    const m = /^(.+?)(?:\((\d+),(\d+)\)|:(\d+):(\d+))\s*-?\s*:?\s*error (TS\d+): (.*)$/.exec(line.trim());
    if (m) errors.push(error(relPath(root, m[1]), Number(m[2] ?? m[4]), `${m[6]}|${m[7].trim()}`));
  }
  return errors;
}

// Where a command-mode error belongs among the changed files. A checker run from a package folder prints paths relative
// to it (packages/web: "src/a.ts"), a workspace runner prefixes each line ("web:typecheck: src/a.ts"), and on Windows
// and macOS the case may differ from git's. Returns the changed file's path, the path as printed when it is a file of
// the repo (then it is not a changed one), or { ambiguous } when several changed files end with it.
function placeOf(root, printed, changed) {
  const lower = new Map(changed.map((f) => [f.toLowerCase(), f]));
  if (lower.has(printed.toLowerCase())) return lower.get(printed.toLowerCase());
  const bare = printed.split(/\s+/).pop();
  if (lower.has(bare.toLowerCase())) return lower.get(bare.toLowerCase());
  if (existsSync(join(root, printed))) return printed;
  const hits = changed.filter((f) => f.toLowerCase().endsWith(`/${bare.toLowerCase()}`));
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) return { ambiguous: hits };
  return printed;
}

const TSCONFIG = /(^|\/)tsconfig[^/]*\.json$/i;

// Typecheck of the given (changed) files. Returns { errors: [{ file, line, fp }], crashes, ms, mode, skipped, ... }.
// mode "files": only these files are checked, through the repo's TypeScript (tsc-changed.mjs), when commands.typecheck
// is a plain tsc run; a changed tsconfig is passed too, for the errors on its own lines. mode "command":
// commands.typecheck runs as written, on the whole project (another checker such as vue-tsc, a package script, project
// references, no typescript package), whenever any file changed; its errors are all returned, placed on the changed
// files where they belong (placeOf), and the caller keeps the ones it wants. Skips when the repo has no typecheck
// command (pure JS, no tsconfig); mode "none" when nothing it could check changed.
export async function typecheck(root, config, files) {
  if (!hasTypecheck(config)) return { errors: [], crashes: [], ms: 0, skipped: true };
  const present = files.filter((f) => existsSync(join(root, f)));
  const cmd = config.commands.typecheck;
  const args = tscArgs(cmd);
  let fallback = args ? null : 'commands.typecheck is not a plain tsc run';
  if (args) {
    const targets = present.filter((f) => LINTABLE.test(f) || TSCONFIG.test(f));
    if (!targets.length) return { errors: [], crashes: [], ms: 0, mode: 'none' };
    const dir = mkdtempSync(join(tmpdir(), 'eh-tsc-'));
    try {
      const input = join(dir, 'in.json');
      const output = join(dir, 'out.json');
      writeFileSync(input, JSON.stringify({ root, args, files: targets }));
      const r = await runCmdAsync(`"${process.execPath}" --max-old-space-size=${TSC_HEAP_MB} "${TSC_WORKER}" "${input}" "${output}"`, root);
      const res = readJsonIf(output);
      if (!res) return { errors: [], crashes: [`typecheck-crash|exit ${r.code}${r.out.trim() ? `: ${tail(r.out, 3)}` : ''}`], ms: r.ms, mode: 'files' };
      if (res.crash) return { errors: [], crashes: [`typecheck-crash|${res.crash}`], ms: r.ms, mode: 'files' };
      if (!res.fallback) {
        const checked = targets.filter((f) => LINTABLE.test(f)).length - res.not_in_program.length;
        return { errors: res.errors.map((e) => error(e.file, e.line, `${e.code}|${e.message}`)), crashes: [], ms: r.ms, mode: 'files', checked, not_in_program: res.not_in_program };
      }
      fallback = res.fallback;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  if (!present.length) return { errors: [], crashes: [], ms: 0, mode: 'none' };
  const r = await runCmdAsync(cmd, root);
  const errors = [];
  const crashes = [];
  for (const e of tscOutputToErrors(root, r.out)) {
    const at = placeOf(root, e.file, present);
    if (at?.ambiguous) crashes.push(`typecheck-unplaced|${e.fp} (the path matches several changed files: ${at.ambiguous.join(', ')})`);
    else errors.push(at === e.file ? e : error(at, e.line, e.fp.slice(e.fp.indexOf('|') + 1)));
  }
  if (r.code !== 0 && errors.length === 0 && crashes.length === 0) crashes.push(`typecheck-failed|${tail(r.out, 3)}`);
  return { errors, crashes, ms: r.ms, mode: 'command', why_command: fallback };
}

export function runnerOf(cmd) {
  if (/\bvitest\b/.test(cmd)) return 'vitest';
  if (/\bjest\b/.test(cmd)) return 'jest';
  return 'unknown';
}

// Runs a unit command ("unit_files" or "unit_related") on files. Returns { fails, passes, crashes, ms }.
export async function unit(root, config, key, files) {
  const out = { fails: [], passes: [], crashes: [], ms: 0 };
  if (!files.length) return out;
  const tpl = config.commands[key];
  const runner = runnerOf(tpl);
  for (const batch of chunkFiles(files)) {
    const t = tmpFile('unit.json');
    const extra = runner === 'jest' ? ` --json --outputFile="${t.path}" --passWithNoTests`
      : runner === 'vitest' ? ` --reporter=json --outputFile="${t.path}" --passWithNoTests` : '';
    const r = await runCmdAsync(`${tpl.replace('{files}', quoteFiles(batch))}${extra}`, root);
    out.ms += r.ms;
    const json = readJsonIf(t.path);
    t.done();
    if (!json) {
      if (r.code !== 0) out.crashes.push(`unit-crash|${key}|${batch[0]}|${tail(r.out, 3)}`);
      continue;
    }
    for (const suite of json.testResults ?? []) {
      const file = relPath(root, suite.name ?? suite.testFilePath ?? '');
      const asserts = suite.assertionResults ?? [];
      let failedHere = 0;
      for (const a of asserts) {
        const fp = `${file}::${a.fullName ?? [...(a.ancestorTitles ?? []), a.title].join(' ')}`;
        if (a.status === 'failed') { out.fails.push(fp); failedHere++; } else if (a.status === 'passed') out.passes.push(fp);
      }
      if (suite.status === 'failed' && failedHere === 0) out.fails.push(`${file}::<suite failed> ${tail(suite.message ?? '', 1)}`);
    }
  }
  return out;
}

export const isTestFile = (config, f) => matchesGlobs(f, config.tests.unit);
export const isSupportFile = (config, f) => matchesGlobs(f, config.tests.support ?? []);
export const fileOfFp = (fp) => fp.split('::')[0];

// Files named in the design's "Detailed Implementation Plan" (backticked paths).
export function planFiles(designMd) {
  const body = mdSection(designMd, 'Detailed Implementation Plan') ?? '';
  const found = new Set();
  for (const m of body.matchAll(/`([^`\s]+)`/g)) if (/[/\\]/.test(m[1]) && /\.[A-Za-z0-9]+$/.test(m[1])) found.add(m[1].replace(/\\/g, '/').replace(/^\.\//, ''));
  return [...found];
}

// A small run skips design review: one module, no process/IPC change, no durable decision, 1 to 3 files in the plan.
// Lives here, not in check-design.mjs, because state.mjs needs it and check-design.mjs imports state.mjs.
export const SMALL_RUN_MAX_FILES = 3;
export function smallRun(state, designMd, decisionsMd) {
  const why = [];
  if ((state.modules?.others ?? []).length || (state.modules?.new ?? []).length) why.push('touches more than one module');
  if (!/^none\.?$/i.test((mdSection(designMd, 'Process and IPC impact') ?? '').trim())) why.push('changes processes or IPC');
  if (/^- Scope: durable\s*$/m.test(decisionsMd)) why.push('records a durable decision');
  const n = planFiles(designMd).length;
  if (n === 0) why.push('the implementation plan names no files');
  if (n > SMALL_RUN_MAX_FILES) why.push(`the plan names ${n} files (small: at most ${SMALL_RUN_MAX_FILES})`);
  return { small: why.length === 0, why };
}

export function smallRunOf(root, config, state) {
  const p = runPaths(root, config, state);
  const read = (f) => (f && existsSync(f) ? readFileSync(f, 'utf8') : '');
  return smallRun(state, read(p.design), read(p.decisions));
}
