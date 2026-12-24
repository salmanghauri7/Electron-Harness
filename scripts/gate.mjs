// Deterministic gate: locks intact, and no NEW lint / typecheck / unit failure versus the baseline.
// With gate.command in eh.config.json the repo's own gate scripts decide lint, typecheck and tests instead (their
// exit code is the result); the lock check, the locked test files and the tree the result describes stay here.
// Usage: gate.mjs  -> writes .eh/runs/<id>/gate-r<N>.json, exit 0 pass / 1 fail. No build: the harness never runs it.
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fail, findRoot, readJson, writeJson, now, runPaths, changedFiles, fileAtBase, worktreeTree, isMain, runCmdAsync, rel } from './lib.mjs';
import { loadConfig, gateCommandsOf } from './check-config.mjs';
import { loadState } from './state.mjs';
import { verify, readLocks } from './locks.mjs';
import { lint, lintContent, typecheck, hasTypecheck, unit, isTestFile, fileOfFp, runnerOf, LINTABLE } from './checks.mjs';

const ANSI = /\x1b\[[0-9;]*m/g;
// Exit codes of the repo gate scripts: 0 pass, 1 new failures, anything else (2, a signal, a missing command) could not run.
// Every one but 0 fails the gate: a gate that could not run is never a pass.
export async function repoGate(root, paths, round, check, command) {
  const r = await runCmdAsync(command, root);
  const log = join(paths.run, `gate-r${round}-${check}.log`);
  writeFileSync(log, r.out);
  const tail = r.out.replace(ANSI, '').trim().split(/\r?\n/).slice(-15).join('\n');
  const what = r.code === 1 ? 'found new failures' : 'could not run';
  const fps = r.code === 0 ? [] : [`${command} exited with ${r.code} (${what}); full output in ${rel(root, log)}${tail ? `\n${tail}` : ''}`];
  return { fps, ms: r.ms, record: { command, exit: r.code, ms: r.ms, log: rel(root, log) } };
}

export async function runGate(root, config, state) {
  const paths = runPaths(root, config, state);
  if (!existsSync(paths.baseline)) throw new Error('no baseline.json; it is taken at the start of TESTS_FIRST');
  const base = readJson(paths.baseline);
  const locked = Object.keys(readLocks(root, config, state)?.files ?? {});
  const result = { round: state.rounds.implement, at: now(), pass: false, checks: {}, new_failures: [], flaky: [] };
  const newFail = (check, fps) => { for (const fp of fps) result.new_failures.push({ check, fp }); };
  const t0 = Date.now();

  // 1. Locks (instant)
  const v = verify(root, config, state);
  const lockProblems = v.missing ? ['nothing locked'] : [...v.changed.map((f) => `changed: ${f}`), ...v.deleted.map((f) => `deleted: ${f}`), ...v.added.map((f) => `new: ${f}`)];

  const changed = changedFiles(root, state.base_commit).filter((f) => existsSync(join(root, f)));

  // 2-4 run at the same time: the round takes as long as the slowest check, not the sum.
  // 2. Lint changed files. Files outside the baseline set are compared with their own base version.
  //    Base versions never change during a run, so their lint results are cached (one ESLint run per file, not per round).
  const lintCheck = async () => {
    const l = await lint(root, config, changed);
    const allowed = new Set(base.lint);
    if (!l.skipped) {
      const cachePath = join(paths.run, 'base-lint.json');
      const cache = existsSync(cachePath) ? readJson(cachePath) : {};
      for (const f of changed.filter((x) => LINTABLE.test(x) && !base.files.includes(x))) {
        if (!(f in cache)) {
          const content = fileAtBase(root, state.base_commit, f);
          const fps = content === null ? [] : await lintContent(root, config, f, content);
          if (fps === null) continue; // ESLint crashed: don't cache, try again next round
          cache[f] = fps;
        }
        for (const fp of cache[f]) allowed.add(fp);
      }
      writeJson(cachePath, cache);
    }
    return { skipped: l.skipped, fps: [...l.fps.filter((fp) => !allowed.has(fp)), ...l.crashes], ms: l.ms };
  };

  // 3. Typecheck (whole project)
  const typecheckCheck = async () => {
    const tc = await typecheck(root, config);
    return { fps: tc.fps.filter((fp) => !base.typecheck.includes(fp)), ms: tc.ms, skipped: Boolean(tc.skipped) };
  };

  // 4. Unit: tests related to changed source + every locked/changed test file. Re-run new failures once.
  //    The two runs stay one after the other: two test runners at once would fight over the same workers.
  //    related: false (a repo gate command runs the tests) keeps only the locked and changed test files: the
  //    harness's own proof that the new tests run and pass.
  const unitCheck = async ({ related = true } = {}) => {
    const source = related ? changed.filter((f) => LINTABLE.test(f) && !isTestFile(config, f)) : [];
    const tests = [...new Set([...locked.filter((f) => isTestFile(config, f)), ...changed.filter((f) => isTestFile(config, f))])].filter((f) => existsSync(join(root, f)));
    const r1 = await unit(root, config, 'unit_related', source);
    const r2 = await unit(root, config, 'unit_files', tests);
    const fails = [...new Set([...r1.fails, ...r2.fails])];
    const candidates = fails.filter((fp) => !base.unit.includes(fp));
    const fps = [...r1.crashes, ...r2.crashes];
    // Proof the tests ran: with Jest or Vitest, every test file passed in must report a test. A file the runner does not
    // pick up (test match settings, a typo) reports nothing, and counting failures alone would pass it.
    const ran = new Set([...r2.passes, ...r2.fails].map(fileOfFp));
    const reported = (f) => ran.has(f) || [...ran].some((x) => x.endsWith(`/${f}`)); // a runner may report the real path of a symlinked root
    if (runnerOf(config.commands.unit_files) !== 'unknown' && !r2.crashes.length) {
      for (const f of tests.filter((x) => !reported(x))) fps.push(`${f}::<no test ran> the runner reported no test for this file (check the runner's test match settings and tests.unit in eh.config.json)`);
    }
    const flaky = [];
    let ms = r1.ms + r2.ms;
    if (candidates.length) {
      const again = await unit(root, config, 'unit_files', [...new Set(candidates.map(fileOfFp))]);
      ms += again.ms;
      for (const fp of candidates) {
        if (again.fails.includes(fp) || !again.passes.includes(fp)) fps.push(fp);
        else if (locked.includes(fileOfFp(fp)) || !existsSync(join(root, fileOfFp(fp))) || fileAtBase(root, state.base_commit, fileOfFp(fp)) === null) fps.push(`${fp} (flaky: passed only on re-run; new tests may not be flaky)`);
        else flaky.push(fp);
      }
    }
    return { fps, flaky, ms, counts: { related_passed: r1.passes.length, files_passed: r2.passes.length, failed: fails.length, ran: ran.size } };
  };

  const repo = gateCommandsOf(config);
  if (!Object.keys(repo).length) {
    const [l, tc, u] = await Promise.all([lintCheck(), typecheckCheck(), unitCheck()]);
    result.checks = { locks: lockProblems.length ? 'fail' : 'ok', lint: l.skipped ? 'skipped' : l.fps.length ? 'fail' : 'ok', typecheck: !hasTypecheck(config) ? 'skipped' : tc.fps.length ? 'fail' : 'ok', unit: u.fps.length ? 'fail' : 'ok' };
    newFail('locks', lockProblems);
    newFail('lint', l.fps);
    newFail('typecheck', tc.fps);
    newFail('unit', u.fps);
    result.flaky = u.flaky;
    result.unit_counts = u.counts;
    result.ms = { total: Date.now() - t0, lint: l.ms, typecheck: tc.ms, unit: u.ms };
  } else {
    // gate.command: each named check is the repo's command; a check it doesn't name stays the harness's own. When the
    // repo runs the tests, the locked and changed test files still run here as "locked_tests", after the repo's
    // command (two test runners at once would fight over the same workers). Everything else runs at the same time.
    const own = { lint: lintCheck, typecheck: typecheckCheck, unit: unitCheck };
    const jobs = [];
    for (const check of ['repo_gate', ...Object.keys(own)]) {
      if (check in repo) {
        const run = repoGate(root, paths, state.rounds.implement, check, repo[check]);
        jobs.push([check, run]);
        if (check === 'repo_gate' || check === 'unit') jobs.push(['locked_tests', run.then(() => unitCheck({ related: false }))]);
      } else if (own[check] && !('repo_gate' in repo)) jobs.push([check, own[check]()]);
    }
    const done = await Promise.all(jobs.map(([, job]) => job));
    result.checks = { locks: lockProblems.length ? 'fail' : 'ok' };
    newFail('locks', lockProblems);
    result.gate_command = {};
    result.ms = { total: Date.now() - t0 };
    jobs.forEach(([check], i) => {
      const r = done[i];
      result.checks[check] = r.skipped ? 'skipped' : r.fps.length ? 'fail' : 'ok';
      newFail(check, r.fps);
      result.ms[check] = r.ms;
      if (r.record) result.gate_command[check] = r.record;
      if (r.counts) { result.flaky = r.flaky; result.unit_counts = r.counts; }
    });
  }

  result.pass = result.new_failures.length === 0;
  // What code review sees this round; round N+1's review diffs against it (delta review).
  try { result.tree = worktreeTree(root); } catch { result.tree = null; }
  writeJson(paths.gate(state.rounds.implement), result);
  return result;
}

async function main() {
  const root = findRoot();
  try {
    const { config, errors } = loadConfig(root);
    if (errors.length) throw new Error(`eh.config.json is invalid (${errors[0]})`);
    const r = await runGate(root, config, loadState(root));
    const s = (ms) => `${Math.round(ms / 1000)}s`;
    const timings = Object.entries(r.ms).filter(([k]) => k !== 'total').map(([k, ms]) => `${k} ${s(ms)}`).join(', ');
    process.stdout.write(`gate round ${r.round}: ${r.pass ? 'PASS' : 'FAIL'}  ${Object.entries(r.checks).map(([k, st]) => `${k}=${st}`).join(' ')}  (${s(r.ms.total)}; in parallel: ${timings})\n`);
    for (const [check, g] of Object.entries(r.gate_command ?? {})) process.stdout.write(`  ${check}: ${g.command} exited with ${g.exit} (${g.log})\n`);
    for (const f of r.new_failures.slice(0, 40)) process.stdout.write(`  new ${f.check}: ${f.fp.split('\n')[0]}\n`);
    if (r.new_failures.length > 40) process.stdout.write(`  ... ${r.new_failures.length - 40} more in gate-r${r.round}.json\n`);
    for (const f of r.flaky) process.stdout.write(`  flaky (existing test, passed on re-run): ${f}\n`);
    process.exit(r.pass ? 0 : 1);
  } catch (err) {
    fail(`gate: ${err.message}`);
  }
}

if (isMain(import.meta.url)) main();
