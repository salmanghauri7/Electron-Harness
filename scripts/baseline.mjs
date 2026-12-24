// Records what already fails before any code changes.
// Usage:
//   baseline.mjs typecheck --detach  -> SETUP: whole-project typecheck of the untouched code, in a background process
//   baseline.mjs typecheck           -> the same in the foreground (what the background process runs)
//   baseline.mjs                     -> start of TESTS_FIRST: lint and related tests for the files the approved
//                                       design names, plus the typecheck from SETUP (waits for it if still running).
// With gate.command, a check the repo's gate script decides needs no run baseline: it is skipped and listed as
// replaced_by_gate_command (the repo script compares with its own base).
// No build anywhere in the harness (owner: never run yarn build).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fail, findRoot, readJson, writeJson, now, runPaths, changedFiles, parseArgs, isMain } from './lib.mjs';
import { loadConfig, replacedChecks } from './check-config.mjs';
import { loadState } from './state.mjs';
import { lint, typecheck, unit, planFiles, isTestFile, LINTABLE } from './checks.mjs';

const WAIT_MAX_MS = 20 * 60 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const typecheckPath = (root, config, state) => join(runPaths(root, config, state).run, 'baseline-typecheck.json');

const NOT_RUN = { fps: [], ms: 0 };

export async function takeTypecheck(root, config, state) {
  const p = typecheckPath(root, config, state);
  if (replacedChecks(config).includes('typecheck')) {
    writeJson(p, { status: 'done', base_commit: state.base_commit, fps: [], ms: 0, replaced_by_gate_command: true, at: now() });
    return NOT_RUN;
  }
  writeJson(p, { status: 'running', pid: process.pid, base_commit: state.base_commit, at: now() });
  const tc = await typecheck(root, config);
  writeJson(p, { status: 'done', base_commit: state.base_commit, fps: tc.fps, ms: tc.ms, at: now() });
  return tc;
}

// Starts takeTypecheck in a detached process and returns at once.
export function detachTypecheck(root, config, state) {
  if (replacedChecks(config).includes('typecheck')) { takeTypecheck(root, config, state); return; }
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'typecheck'], { cwd: root, detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  writeJson(typecheckPath(root, config, state), { status: 'running', pid: child.pid, base_commit: state.base_commit, at: now() });
}

// The SETUP typecheck for this base commit (waiting while it runs), or a fresh one when it is missing, stale or died.
async function baseTypecheck(root, config, state) {
  if (replacedChecks(config).includes('typecheck')) return NOT_RUN;
  const p = typecheckPath(root, config, state);
  const start = Date.now();
  while (existsSync(p) && Date.now() - start < WAIT_MAX_MS) {
    let t;
    try { t = readJson(p); } catch { await sleep(500); continue; } // read while the writer is mid-write
    if (t.base_commit !== state.base_commit) break;
    if (t.status === 'done') return { fps: t.fps, ms: t.ms, reused: true };
    if (!alive(t.pid)) break;
    await sleep(2000);
  }
  return typecheck(root, config);
}

export async function takeBaseline(root, config, state) {
  const paths = runPaths(root, config, state);
  if (!existsSync(paths.design)) throw new Error(`design not found at ${paths.design}`);
  const codeChanges = changedFiles(root, state.base_commit).filter((f) => LINTABLE.test(f) || isTestFile(config, f));
  if (codeChanges.length) throw new Error(`code already changed since base (${codeChanges.slice(0, 5).join(', ')}); the baseline must be taken before tests or code are written`);
  const files = planFiles(readFileSync(paths.design, 'utf8')).filter((f) => existsSync(join(root, f)));
  // Lint, related tests and the typecheck (usually already done at SETUP) run at the same time.
  const replaced = replacedChecks(config);
  const [l, u, tc] = await Promise.all([
    replaced.includes('lint') ? { fps: [], crashes: [], ms: 0 } : lint(root, config, files),
    replaced.includes('unit') ? { fails: [], crashes: [], ms: 0 } : unit(root, config, 'unit_related', files.filter((f) => LINTABLE.test(f) && !isTestFile(config, f))),
    baseTypecheck(root, config, state),
  ]);
  const baseline = {
    at: now(),
    base_commit: state.base_commit,
    files,
    lint: [...l.fps, ...l.crashes],
    typecheck: tc.fps,
    unit: [...u.fails, ...u.crashes],
    ms: { lint: l.ms, typecheck: tc.ms, unit: u.ms },
    typecheck_from_setup: Boolean(tc.reused),
    ...(replaced.length ? { replaced_by_gate_command: replaced } : {}),
  };
  writeJson(paths.baseline, baseline);
  return baseline;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = findRoot();
  try {
    const { config, errors } = loadConfig(root);
    if (errors.length) throw new Error(`eh.config.json is invalid (${errors[0]})`);
    const state = loadState(root);
    const s = (ms) => `${Math.round(ms / 1000)}s`;
    if (args._[0] === 'typecheck') {
      if (!state.base_commit) throw new Error('no base_commit in state; SETUP records it first');
      if (replacedChecks(config).includes('typecheck')) {
        await takeTypecheck(root, config, state);
        process.stdout.write('baseline typecheck: not taken, the repo\'s gate.command decides the typecheck\n');
      } else if (args.detach) {
        detachTypecheck(root, config, state);
        process.stdout.write('baseline typecheck started in the background\n');
      } else {
        const tc = await takeTypecheck(root, config, state);
        process.stdout.write(`baseline typecheck: ${tc.fps.length} existing error(s) (${s(tc.ms)})\n`);
      }
    } else {
      const b = await takeBaseline(root, config, state);
      process.stdout.write(`baseline: ${b.files.length} plan files; already failing: lint ${b.lint.length}, typecheck ${b.typecheck.length}, unit ${b.unit.length} (lint ${s(b.ms.lint)}, unit ${s(b.ms.unit)}, typecheck ${b.typecheck_from_setup ? 'from SETUP' : s(b.ms.typecheck)})${b.replaced_by_gate_command ? `; not taken, the repo's gate.command decides: ${b.replaced_by_gate_command.join(', ')}` : ''}\n`);
    }
  } catch (err) {
    fail(`baseline: ${err.message}`);
  }
}

if (isMain(import.meta.url)) main();
