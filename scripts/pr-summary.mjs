// Builds .eh/runs/<id>/pr.md from state and artifacts.
// Usage: pr-summary.mjs
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fail, findRoot, readJson, runPaths, rel, reviewReports, changedFiles, filesAtBase, diffCounts, matchesGlobs, isMain, loadDecisions } from './lib.mjs';
import { loadConfig } from './check-config.mjs';
import { loadState } from './state.mjs';
import { sectionsByPrefix } from './check-design.mjs';
import { checkReview } from './check-review.mjs';
import { changedSinceGate } from './evidence.mjs';

const read = (p) => (p && existsSync(p) ? readFileSync(p, 'utf8') : '');
const rows = (body) => body.split(/\r?\n/).filter((l) => /^\|/.test(l.trim()) && !/^\|\s*-/.test(l.trim())).slice(1)
  .map((l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));

// Test and support files that existed at base_commit and the run changed or deleted: a rewritten test must be visible.
export function existingTestChanges(root, config, state) {
  const globs = [...config.tests.unit, ...(config.tests.support ?? [])];
  let changed;
  try { changed = changedFiles(root, state.base_commit).filter((f) => matchesGlobs(f, globs)); } catch {
    return `Not checked: git cannot compare with base_commit ${state.base_commit}. Compare the test files by hand (git diff <start commit> --stat).`;
  }
  const atBase = new Set(filesAtBase(root, state.base_commit));
  const lines = changed.filter((f) => atBase.has(f)).sort().map((f) => {
    if (!existsSync(join(root, f))) return `${f}: deleted`;
    const c = diffCounts(root, state.base_commit, f);
    return `${f}: changed (+${c.added} \u2212${c.removed} lines${c.expectations ? `, ${c.expectations} expectation line(s) removed or rewritten` : ''})`;
  });
  const added = changed.filter((f) => !atBase.has(f) && matchesGlobs(f, config.tests.unit) && existsSync(join(root, f))).length;
  return lines.length
    ? `These tests existed before the run. Check that every change is intended.\n${lines.map((l) => `- ${l}`).join('\n')}`
    : `None. The run added ${added} new test file(s) and changed no existing one.`;
}

export function buildPr(root, config, state) {
  const p = runPaths(root, config, state);
  const design = read(p.design);
  const sec = sectionsByPrefix(design);
  const overview = (sec('Overview') ?? '').trim().split(/\r?\n\r?\n/)[0] || state.title;
  const acs = (sec('Acceptance criteria') ?? '').split(/\r?\n/).map((l) => /^\s*-\s+\**(AC-\d+)\**[:.]?\s*(.*)$/.exec(l)).filter(Boolean);
  const plan = rows(sec('Test plan') ?? '');
  const red = rows(read(p.red));
  const reviews = reviewReports(p.run);
  const lastCode = reviews.filter((f) => f.startsWith('code-')).at(-1);
  const minors = lastCode ? rows(read(join(p.run, lastCode))).filter((r) => r[1] === 'minor' && !/^accepted/.test(r[6] ?? '')) : [];
  const overridden = reviews.flatMap((f) => rows(read(join(p.run, f))).filter((r) => /^overridden/.test(r[6] ?? '')).map((r) => `${r[0]} (${f.replace('.md', '')}): ${r[6]}`));
  const gates = readdirSync(p.run).filter((f) => /^gate-r\d+\.json$/.test(f)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const lastGate = gates.length ? readJson(join(p.run, gates.at(-1))) : null;
  // The gate result describes the tree it checked: source or test files changed after it were neither gated nor reviewed.
  const after = lastGate ? changedSinceGate(root, config, lastGate) : [];
  const gate = lastGate
    ? `Round ${lastGate.round}: ${lastGate.pass ? 'PASS' : 'FAIL'} (${Object.entries(lastGate.checks ?? {}).map(([k, s]) => `${k} ${s}`).join(', ')})${lastGate.pass ? '' : `, ${lastGate.new_failures?.length ?? 0} new failure(s)`}.${Object.keys(lastGate.gate_command ?? {}).length ? `\nRepo gate (gate.command): ${Object.entries(lastGate.gate_command).map(([c, g]) => `${c} \`${g.command}\` exit ${g.exit}`).join(', ')}.` : ''}${after.length ? `\n**Changed after this gate result, so neither gated nor reviewed:** ${after.join(', ')}. Run the gate again (and the code review) before you open the pull request.` : ''}`
    : 'No gate run.';
  const locks = existsSync(p.locks) ? readJson(p.locks) : null;
  // This run's decisions: its own decisions/<run-id>.md in each touched module (DECISIONS.md is frozen).
  const decisionsAdded = [];
  for (const m of [state.modules.primary, ...state.modules.others, ...state.modules.new].filter(Boolean)) {
    const docs = config.modules[m]?.docs;
    if (!docs) continue;
    for (const d of loadDecisions(join(root, docs)).entries.filter((x) => x.file === `decisions/${state.id}.md`)) {
      decisionsAdded.push(`${m}: ${d.id} — ${d.title}${d.supersedes.length ? ` (supersedes ${d.supersedes.join(', ')})` : ''}`);
    }
  }
  const list = (xs, empty = 'None.') => (xs.length ? xs.map((x) => `- ${x}`).join('\n') : empty);

  return [
    `# ${state.ticket ? `${state.ticket}: ` : ''}${state.title}`,
    '',
    ...(state.trivial ? ['> Trivial run: the grill and design review phases were skipped (`/eh:start --trivial`). Tests-first, implement, gate and code review ran as usual.', ''] : []),
    '## Summary',
    overview,
    '',
    '## Acceptance criteria and tests',
    ...acs.map(([, id, text]) => {
      const tests = red.filter((r) => r[0] === id).map((r) => `\`${r[1]}\` (${r[2]})`);
      const manual = plan.filter((r) => r[0] === id && r[1].toLowerCase() === 'manual').map((r) => `manual check: ${r[3]}`);
      return `- **${id}** ${text}\n  - ${[...tests, ...manual].join('\n  - ') || 'no test recorded'}`;
    }),
    '',
    '## Existing tests changed or deleted',
    existingTestChanges(root, config, state),
    '',
    '## Manual checks before merge',
    list(plan.filter((r) => (r[1] ?? '').toLowerCase() === 'manual').map((r) => `${r[0]}: ${r[3]}`)),
    '',
    '## Rules in play',
    (sec('Rules in play') ?? 'None.').trim(),
    '',
    '## Decisions added',
    list(decisionsAdded),
    '',
    '## Overrides',
    list([...state.overrides.map((o) => `${o.kind} round ${o.round}: ${o.reason}`), ...overridden]),
    '',
    '## Gate',
    gate,
    '',
    '## Test locks',
    locks ? `First locked ${locks.at}.\n${list((locks.relocked ?? []).map((r) => `Re-locked ${r.at}: ${r.files.join(', ') || 'no file changed'}`), 'Locked once, never re-locked.')}` : 'Nothing locked.',
    '',
    '## Known minor findings (not fixed)',
    list(minors.map((r) => `${r[0]} ${r[2]}: ${r[4]}`)),
    '',
    '## Flaky tests (existing, passed on re-run)',
    list(lastGate?.flaky ?? []),
    '',
    '## Rounds',
    `Design review: ${state.rounds.design_review}. Implement: ${state.rounds.implement}.`,
    '',
    '## Links',
    `- Design: ${p.design ? rel(root, p.design) : 'n/a'}`,
    `- Decisions: ${p.decisions ? rel(root, p.decisions) : 'n/a'}`,
    `- Reviews: ${p.reviews ? rel(root, p.reviews) : 'n/a'} (${reviews.map((f) => `${f.replace('.md', '')} ${checkReview(read(join(p.run, f))).summary?.verdict ?? '?'}`).join(', ') || 'none'})`,
    '',
  ].join('\n');
}

if (isMain(import.meta.url)) {
  const root = findRoot();
  try {
    const { config, errors } = loadConfig(root);
    if (errors.length) throw new Error(`eh.config.json is invalid (${errors[0]})`);
    const state = loadState(root);
    const out = runPaths(root, config, state).pr;
    writeFileSync(out, buildPr(root, config, state));
    process.stdout.write(`wrote ${out}\n`);
  } catch (err) {
    fail(`pr-summary: ${err.message}`);
  }
}
