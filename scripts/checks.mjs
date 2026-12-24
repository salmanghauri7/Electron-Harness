// Shared lint / typecheck / unit runners for baseline and gate.
// Every failure becomes a stable fingerprint string so baseline and gate results can be compared.
import { existsSync, readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { runCmd, runCmdAsync, chunkFiles, quoteFiles, rel, matchesGlobs, mdSection, runPaths } from './lib.mjs';

export const LINTABLE = /\.(c|m)?(j|t)sx?$/;
const ANSI = /\x1b\[[0-9;]*m/g;
const tail = (s, n = 15) => s.replace(ANSI, '').trim().split(/\r?\n/).slice(-n).join('\n');

function tmpFile(name) {
  const dir = mkdtempSync(join(tmpdir(), 'eh-'));
  return { path: join(dir, name), done: () => rmSync(dir, { recursive: true, force: true }) };
}
const readJsonIf = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };
const relPath = (root, p) => rel(root, isAbsolute(p) ? p : join(root, p));

function lintJsonToFps(root, json) {
  const fps = [];
  for (const f of json) for (const m of f.messages ?? []) if (m.severity === 2) fps.push(`${relPath(root, f.filePath)}|${m.ruleId ?? 'parse'}|${m.message}`);
  return fps;
}

export const hasLint = (config) => Boolean(config.commands.lint_files);

// ESLint on files. Returns { fps, crashes, ms, skipped }. Skips when the repo has no ESLint (no lint_files).
export async function lint(root, config, files) {
  const out = { fps: [], crashes: [], ms: 0, skipped: !hasLint(config) };
  if (out.skipped) return out;
  for (const batch of chunkFiles(files.filter((f) => LINTABLE.test(f) && existsSync(join(root, f))))) {
    const t = tmpFile('lint.json');
    const r = await runCmdAsync(`${config.commands.lint_files.replace('{files}', quoteFiles(batch))} --format json --output-file "${t.path}"`, root);
    out.ms += r.ms;
    const json = readJsonIf(t.path);
    t.done();
    if (json) out.fps.push(...lintJsonToFps(root, json));
    else if (r.code !== 0) out.crashes.push(`lint-crash|${batch[0]}|${tail(r.out, 3)}`);
  }
  return out;
}

// ESLint on a file's content at the base commit, via stdin (never touches the working tree).
export async function lintContent(root, config, file, content) {
  if (!hasLint(config)) return [];
  const t = tmpFile('lint.json');
  const r = await runCmdAsync(`${config.commands.lint_files.replace('{files}', `--stdin --stdin-filename "${file}"`)} --format json --output-file "${t.path}"`, root, content);
  const json = readJsonIf(t.path);
  t.done();
  return json ? lintJsonToFps(root, json) : r.code === 0 ? [] : null;
}

export const hasTypecheck = (config) => Boolean(config.commands.typecheck);

// Typecheck. tsc formats: "file(1,2): error TS123: msg" and pretty "file:1:2 - error TS123: msg".
// Skips when the repo has no typecheck command (pure JS, no tsconfig).
export async function typecheck(root, config) {
  if (!hasTypecheck(config)) return { fps: [], ms: 0, code: 0, skipped: true };
  const r = await runCmdAsync(config.commands.typecheck, root);
  const fps = [];
  for (const line of r.out.replace(ANSI, '').split(/\r?\n/)) {
    const m = /^(.+?)(?:\((\d+),(\d+)\)|:(\d+):(\d+))\s*-?\s*:?\s*error (TS\d+): (.*)$/.exec(line.trim());
    if (m) fps.push(`${relPath(root, m[1])}|${m[6]}|${m[7].trim()}`);
  }
  if (r.code !== 0 && fps.length === 0) fps.push(`typecheck-failed|${tail(r.out, 3)}`);
  return { fps, ms: r.ms, code: r.code };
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
