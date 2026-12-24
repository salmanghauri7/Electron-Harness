// Validates a review report, drops minor findings without location or reference (rewriting the file),
// and prints a JSON summary the orchestrator uses for loop decisions. A blocker or major without them is an error, never dropped.
// Usage: check-review.mjs <report.md>
//        check-review.mjs --bundle   -> joins the run's per-round reports into docs/<module>/designs/<id>-reviews.md
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fail, frontMatter, findRoot, mdSection, runPaths, reviewReports, isMain } from './lib.mjs';
import { loadConfig } from './check-config.mjs';
import { loadState } from './state.mjs';

// C-n: a PR review comment, the requirement in a pr-fix spec. A module decision is an old D-NNN (DECISIONS.md) or a
// new <run-id>/D-n (decisions/<run-id>.md).
const REF = /\b(AC-\d+|R-\d{3,}|D-\d{3,}|[A-Za-z0-9][A-Za-z0-9._-]*\/D-\d+|G-\d+|C-\d+)\b/;
const COLS = ['ID', 'Severity', 'Location', 'Reference', 'Finding', 'Required change', 'Resolution'];

// R-ids the run's checklist.md asks about (one "- [ ] R-NNN — ..." line each).
export const checklistIds = (checklistMd) => [...checklistMd.matchAll(/^- \[ \] (R-\d{3,})\b/gm)].map((m) => m[1]);

// R-ids with no pass / fail / n/a / unchanged line under the report's "## Checklist".
// This is what stops a long rule list from losing rules in the middle: a skipped rule fails the report.
export function missingChecklistIds(md, ids) {
  const section = mdSection(md, 'Checklist') ?? '';
  return ids.filter((id) => !new RegExp(`^\\s*-\\s*${id}\\b.*\\b(pass|fail|n/a|unchanged)\\b`, 'im').test(section));
}

export function checkReview(md, ruleIds = []) {
  const errors = [];
  const fm = frontMatter(md);
  if (!fm) return { errors: ['front matter (kind, round, verdict) missing'] };
  const kind = fm.kind;
  if (!['design', 'code'].includes(kind)) errors.push('front matter: kind must be design or code');
  if (!/^\d+$/.test(fm.round ?? '')) errors.push('front matter: round must be a number');
  const verdicts = kind === 'code' ? ['approve', 'changes-required'] : ['findings'];
  if (!verdicts.includes(fm.verdict)) errors.push(`front matter: verdict must be ${verdicts.join(' or ')}`);

  const lines = md.split(/\r?\n/);
  const header = lines.findIndex((l) => /^\|\s*ID\s*\|/i.test(l.trim()));
  if (header < 0) return { errors: [...errors, `findings table missing (columns: ${COLS.join(' | ')})`] };
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  if (cells(lines[header]).join('|').toLowerCase() !== COLS.join('|').toLowerCase()) errors.push(`findings table columns must be: ${COLS.join(' | ')}`);

  const keep = [];
  let dropped = 0;
  const counts = { blocker: 0, major: 0, minor: 0, unresolved: 0 };
  let i = header + 2;
  for (; i < lines.length && /^\|/.test(lines[i].trim()); i++) {
    const [id, sev, loc, ref, , change, resolution = ''] = cells(lines[i]);
    const locOk = kind === 'code' ? /\S+:\d+/.test(loc) : !!loc;
    const refOk = REF.test(ref ?? '') || (kind === 'design' && /\b(std|lens):[a-z0-9-]+\b/.test(ref ?? ''));
    // Only a minor finding without evidence is dropped. A blocker, a major or an unknown severity goes back to be fixed, so no finding is lost.
    if ((!locOk || !refOk) && sev === 'minor') { dropped++; continue; }
    if (!locOk) errors.push(`${id}: Location needs ${kind === 'code' ? 'file:line' : 'the design section'}`);
    if (!refOk) errors.push(`${id}: Reference must be AC-n, R-NNN, D-NNN, <run-id>/D-n, G-NN or C-n${kind === 'design' ? ' (or std:<standard>, lens:<lens>)' : ''}`);
    const idOk = kind === 'code' ? /^CF-\d+-\d+$/.test(id) : /^DF-\d+$/.test(id);
    if (!idOk) errors.push(`${id}: id must look like ${kind === 'code' ? 'CF-<round>-<n>' : 'DF-<n>'}`);
    if (!(sev in counts) || sev === 'unresolved') errors.push(`${id}: severity must be blocker, major or minor`);
    else counts[sev]++;
    if (!change) errors.push(`${id}: Required change is empty`);
    if (resolution && !/^(accepted|rejected: \S.*|overridden: \S.*)$/.test(resolution)) errors.push(`${id}: Resolution must be "accepted", "rejected: <reason>" or "overridden: <reason>"`);
    if (!resolution) counts.unresolved++;
    keep.push(lines[i]);
  }
  if (kind === 'code' && fm.verdict === 'approve' && counts.blocker + counts.major > 0) errors.push('verdict approve is not allowed with blocker or major findings');
  const missing = kind === 'code' ? missingChecklistIds(md, ruleIds) : [];
  if (missing.length) errors.push(`## Checklist has no pass/fail/n/a line for ${missing.join(', ')} (every rule in checklist.md needs one)`);
  const total = dropped + Number(fm.dropped ?? 0);
  const rewritten = dropped
    ? [...lines.slice(0, header + 2), ...keep, ...lines.slice(i)].join('\n').replace(/^dropped:.*$/m, '').replace(/^---\r?\n/, `---\ndropped: ${total}\n`).replace(/\n{3,}/g, '\n\n')
    : null;
  return { errors, rewritten, summary: { kind, round: Number(fm.round), verdict: fm.verdict, ...counts, dropped: total } };
}

// One committed file per run instead of a folder of per-round reports. Returns the number of reports joined.
export function bundleReviews(root, config, state) {
  const p = runPaths(root, config, state);
  const files = reviewReports(p.run);
  if (!files.length || !p.reviews) return 0; // small run before code review, or a pr-fix run (nothing goes to docs/)
  const parts = files.map((f) => {
    const md = readFileSync(join(p.run, f), 'utf8');
    const body = md.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').replace(/^# .*\r?\n/m, '').replace(/^## /gm, '### ').trim();
    return `## ${f.startsWith('code') ? 'Code' : 'Design'} review r${/\d+/.exec(f)[0]} (verdict: ${checkReview(md).summary?.verdict ?? '?'})\n\n${body}`;
  });
  writeFileSync(p.reviews, `# Reviews: ${state.id}\n\n<!-- Built by EH from the run's review reports (check-review.mjs --bundle). Do not edit by hand. -->\n\n${parts.join('\n\n')}\n`);
  return files.length;
}

if (isMain(import.meta.url) && process.argv[2] === '--bundle') {
  try {
    const root = findRoot();
    const { config, errors } = loadConfig(root);
    if (errors.length) throw new Error(`eh.config.json is invalid (${errors[0]})`);
    const state = loadState(root);
    const n = bundleReviews(root, config, state);
    process.stdout.write(`joined ${n} report(s) into ${runPaths(root, config, state).reviews}\n`);
  } catch (err) {
    fail(`check-review: ${err.message}`);
  }
} else if (isMain(import.meta.url)) {
  const file = process.argv[2];
  if (!file) fail('usage: check-review.mjs <report.md>');
  // The run's checklist.md sits next to its review reports.
  const checklist = join(dirname(file), 'checklist.md');
  const ids = existsSync(checklist) ? checklistIds(readFileSync(checklist, 'utf8')) : [];
  const { errors, rewritten, summary } = checkReview(readFileSync(file, 'utf8'), ids);
  if (rewritten) writeFileSync(file, rewritten);
  if (errors.length) fail(`check-review: ${errors.length} problem(s):\n${errors.map((x) => `  - ${x}`).join('\n')}`);
  process.stdout.write(`${JSON.stringify(summary)}\n`);
}
