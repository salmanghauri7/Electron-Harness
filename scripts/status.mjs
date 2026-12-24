// Usage: status.mjs            -> the active run
//        status.mjs --report   -> metrics across every run folder in this checkout
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fail, findRoot, readJson, activeRunId, ehDir, runPaths, parseArgs, reviewReports, isMain } from './lib.mjs';
import { loadConfig } from './check-config.mjs';
import { loadState } from './state.mjs';
import { checkReview } from './check-review.mjs';

const mins = (ms) => `${Math.round(ms / 60000)}m`;

export function phaseTimes(state) {
  const t = {};
  const h = state.phase_history;
  for (let i = 0; i < h.length; i++) {
    const end = h[i + 1] ? Date.parse(h[i + 1].at) : Date.parse(state.updated_at);
    t[h[i].to] = (t[h[i].to] ?? 0) + (end - Date.parse(h[i].at));
  }
  return t;
}

function runMetrics(root, config, state) {
  const p = runPaths(root, config, state);
  const findings = { blocker: 0, major: 0, minor: 0, dropped: 0 };
  for (const f of reviewReports(p.run)) {
    const s = checkReview(readFileSync(join(p.run, f), 'utf8')).summary;
    if (s) for (const k of Object.keys(findings)) findings[k] += s[k] ?? 0;
  }
  const gates = existsSync(p.run) ? readdirSync(p.run).filter((f) => /^gate-r\d+\.json$/.test(f)).map((f) => readJson(join(p.run, f))) : [];
  return { findings, gateFails: gates.filter((g) => !g.pass).length, flaky: [...new Set(gates.flatMap((g) => g.flaky ?? []))] };
}

if (isMain(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const root = findRoot();
  try {
    const { config, errors } = loadConfig(root);
    if (errors.length) throw new Error(`eh.config.json is invalid (${errors[0]})`);
    if (!args.report) {
      const id = activeRunId(root);
      if (!id) { process.stdout.write('No active run in this checkout.\n'); process.exit(0); }
      const s = loadState(root);
      const m = runMetrics(root, config, s);
      process.stdout.write([
        `Run ${s.id}${s.ticket ? ` (${s.ticket})` : ''}: ${s.title}`,
        `Type ${s.type}${s.pr ? ` (PR #${s.pr.number}, ${s.pr.url})` : ''}, module ${s.modules.primary ?? '(not chosen yet)'}${s.modules.others.length ? ` + ${s.modules.others.join(', ')}` : ''}`,
        `Phase ${s.phase}${s.guard_off ? ' (path guard OFF: user fixing by hand)' : ''}`,
        `Rounds: design review ${s.rounds.design_review}/${config.limits.design_review_rounds}, implement ${s.rounds.implement}/${config.limits.implement_rounds}`,
        `Findings so far: ${m.findings.blocker} blocker, ${m.findings.major} major, ${m.findings.minor} minor; gate failures ${m.gateFails}`,
        `Overrides: ${s.overrides.length}. Open items: ${s.open_items.length}.`,
        `Last change: ${s.phase_history.at(-1).from ?? 'start'} -> ${s.phase} at ${s.phase_history.at(-1).at}`,
      ].join('\n') + '\n');
    } else {
      const dir = join(ehDir(root), 'runs');
      const ids = existsSync(dir) ? readdirSync(dir).filter((d) => existsSync(join(dir, d, 'state.json'))) : [];
      if (!ids.length) { process.stdout.write('No runs in this checkout.\n'); process.exit(0); }
      const lines = ['| Run | Type | Phase | Design rounds | Implement rounds | Blocker/Major/Minor | Dropped | Overrides | Gate fails | Flaky | Time per phase |', '|---|---|---|---|---|---|---|---|---|---|---|'];
      for (const id of ids) {
        const s = readJson(join(dir, id, 'state.json'));
        const m = runMetrics(root, config, s);
        const times = Object.entries(phaseTimes(s)).map(([k, v]) => `${k} ${mins(v)}`).join(', ');
        lines.push(`| ${id} | ${s.type} | ${s.phase} | ${s.rounds.design_review} | ${s.rounds.implement} | ${m.findings.blocker}/${m.findings.major}/${m.findings.minor} | ${m.findings.dropped} | ${s.overrides.length} | ${m.gateFails} | ${m.flaky.length} | ${times} |`);
      }
      process.stdout.write(`${lines.join('\n')}\n`);
    }
  } catch (err) {
    fail(`status: ${err.message}`);
  }
}
