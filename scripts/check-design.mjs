// Validates the design file and the run's decisions file.
// Usage: check-design.mjs                 -> design of the active run
//        check-design.mjs --decisions [--final]  -> decisions file (--final: grill is closing)
//        check-design.mjs --small                -> is this a small run (design review may be skipped)?
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fail, findRoot, frontMatter, runPaths, parseArgs, isMain, RUN_ID, decisionIds, loadDecisions } from './lib.mjs';
import { loadConfig } from './check-config.mjs';
import { loadState } from './state.mjs';
import { smallRunOf } from './checks.mjs';

const PLUGIN = fileURLToPath(new URL('..', import.meta.url));
export const EGM_SECTIONS = ['Overview', 'The Problem', 'Goals', 'Non-Goals', 'Technical Plan', 'Alternatives Considered', 'Detailed Implementation Plan'];
export const HARNESS_SECTIONS = ['Acceptance criteria', 'Test plan', 'Process and IPC impact', 'Rules in play', 'Docs impact'];
const DECISION_SECTIONS = ['Prompt', 'Context found', 'Decisions', 'Coverage', 'Open items', 'Summary'];

// "## Heading" → body; matched by prefix so "Technical Plan (Architecture)" counts as "Technical Plan".
export function sectionsByPrefix(md) {
  const out = {};
  let cur = null;
  for (const line of md.replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/)) {
    const h = /^##\s+(.+?)\s*$/.exec(line);
    if (h) { cur = h[1]; out[cur] = ''; } else if (cur) out[cur] += `${line}\n`;
  }
  return (name) => {
    const key = Object.keys(out).find((k) => k.toLowerCase().startsWith(name.toLowerCase()));
    return key === undefined ? null : out[key];
  };
}

// A G-entry id on its own: not the end of a run id or ticket (BUG-12/D-1 holds no G-12).
const G_ID = /(?<![\w-])G-\d+/g;
const gIdsIn = (text) => (text ?? '').match(G_ID) ?? [];

const tableRows = (body) => (body ?? '').split(/\r?\n/).filter((l) => /^\|/.test(l.trim()) && !/^\|\s*-/.test(l.trim()))
  .map((l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())).slice(1);

// "## N. Title" headings of a checklist file, in file order, each with the number its heading shows (gaps allowed).
export const parseChecklist = (md) => [...md.matchAll(/^##\s+(\d+)\.\s+(.+?)\s*$/gm)].map((m) => ({ num: Number(m[1]), title: m[2] }));

// The grill checklist: grill_checklist as a path (the repo's own file, the source of truth; the template when the file
// is missing), or as a list of extra questions after the template's items. Coverage rows match an item by its number.
export function checklistItems(config, root = null) {
  const template = () => parseChecklist(readFileSync(join(PLUGIN, 'templates', 'grill-checklist.md'), 'utf8'));
  const g = config.grill_checklist;
  if (typeof g === 'string') {
    const file = root ? join(root, g) : null;
    return file && existsSync(file) ? parseChecklist(readFileSync(file, 'utf8')) : template();
  }
  const base = template();
  let next = Math.max(0, ...base.map((b) => b.num));
  return [...base, ...(Array.isArray(g) ? g : []).map((title) => ({ num: ++next, title }))];
}

export function gEntries(md) {
  return [...md.matchAll(/^### (G-(\d+)) — (.+)$/gm)].map((m) => {
    const bodyStart = m.index + m[0].length;
    const next = md.slice(bodyStart).search(/^#{2,3} /m);
    return { id: m[1], num: Number(m[2]), body: md.slice(m.index, next < 0 ? undefined : bodyStart + next) };
  });
}

export function checkDecisionsFile(md, items, { final = false } = {}) {
  const e = [];
  const fm = frontMatter(md);
  if (!fm) e.push('front matter (--- run/ticket/type/modules/status ---) missing');
  else {
    for (const k of ['run', 'type', 'modules', 'status']) if (!fm[k] || (Array.isArray(fm[k]) && !fm[k].length)) e.push(`front matter: ${k} missing`);
    if (fm.status && !['in-progress', 'complete'].includes(fm.status)) e.push('front matter: status must be in-progress or complete');
  }
  const sec = sectionsByPrefix(md);
  for (const s of DECISION_SECTIONS) if (sec(s) === null) e.push(`section "## ${s}" missing`);

  const gs = gEntries(md);
  gs.forEach((g, i) => {
    if (i > 0 && g.num <= gs[i - 1].num) e.push(`${g.id}: numbers must increase (append-only)`);
    for (const f of ['Question', 'Answer', 'Why', 'Source', 'Scope']) if (!new RegExp(`^- ${f}: \\S`, 'm').test(g.body)) e.push(`${g.id}: "- ${f}:" missing or empty`);
    const src = /^- Source: (.+)$/m.exec(g.body)?.[1] ?? '';
    if (src && !new RegExp(`^(user|confirmed-code \\(\\S+:\\d+.*\\)|D-\\d{3,}|${RUN_ID}/D-\\d+)`).test(src)) e.push(`${g.id}: Source must be "user", "confirmed-code (path:line)", "D-NNN" or "<run-id>/D-n"`);
    const scope = /^- Scope: (.+)$/m.exec(g.body)?.[1]?.trim();
    if (scope && !['durable', 'ticket-only'].includes(scope)) e.push(`${g.id}: Scope must be durable or ticket-only`);
  });

  const opens = (sec('Open items') ?? '').split(/\r?\n/).filter((l) => /^- O-\d+/.test(l));
  for (const o of opens) if (!/^- O-\d+ \((blocking|non-blocking)\): \S/.test(o)) e.push(`open item "${o.slice(0, 40)}" must look like "- O-1 (non-blocking): text"`);

  if (final) {
    const ids = new Set(gs.map((g) => g.id));
    const rows = tableRows(sec('Coverage'));
    items.forEach((item, i) => {
      // An item is { num, title } (checklistItems), or a bare string numbered by its position.
      const n = typeof item === 'string' ? i + 1 : item.num;
      const title = typeof item === 'string' ? item : item.title;
      const row = rows.find((r) => Number(r[0]) === n);
      if (!row) { e.push(`coverage: item ${n} "${title.slice(0, 50)}" has no row`); return; }
      const [, , status = '', ref = ''] = row;
      if (status === 'answered') { if (!(ref.match(/G-\d+/g) ?? []).every((g) => ids.has(g)) || !/G-\d+/.test(ref)) e.push(`coverage ${n}: answered needs an existing G-id in Ref`); }
      else if (status === 'n/a') { if (!ref) e.push(`coverage ${n}: n/a needs a reason in Ref`); }
      else if (status === 'open') { if (!opens.some((o) => o.includes(ref) && o.includes('(non-blocking)'))) e.push(`coverage ${n}: open needs a non-blocking O-id in Ref`); }
      else e.push(`coverage ${n}: Status must be answered, n/a or open`);
    });
    if (opens.some((o) => o.includes('(blocking)'))) e.push('a blocking open item remains: the grill cannot close');
    if (!(sec('Summary') ?? '').trim()) e.push('Summary is empty');
  }
  return e;
}

// Decision id → status over every module's DECISIONS.md and decisions/ (loadDecisions). Old ids repeat across modules
// (each has its own D-001) and a run touching two modules has <run-id>/D-1 in both. The first module that has the id
// decides: the modules named in `first` (the run's primary module, then its others), then the rest in config order.
export function decisionStatuses(root, config, first = []) {
  const ids = new Map();
  const names = [...new Set([...first.filter((m) => config.modules[m]), ...Object.keys(config.modules)])];
  for (const name of names) {
    for (const d of loadDecisions(join(root, config.modules[name].docs)).entries) if (!ids.has(d.id)) ids.set(d.id, d.status);
  }
  return ids;
}

export function checkDesignFile(md, { type, gIds, dIds, rIds }) {
  const e = [];
  const fm = frontMatter(md);
  if (!fm) e.push('front matter missing');
  else {
    for (const k of ['run', 'type', 'modules', 'status', 'decisions']) if (!fm[k]) e.push(`front matter: ${k} missing`);
    if (fm.status && !['draft', 'in-review', 'approved', 'amended'].includes(fm.status)) e.push('front matter: status must be draft, in-review, approved or amended');
    if (fm.status === 'approved' && (!fm.approved_by || !fm.approved_at)) e.push('front matter: approved needs approved_by and approved_at');
  }
  const sec = sectionsByPrefix(md);
  for (const s of [...EGM_SECTIONS, ...HARNESS_SECTIONS, ...(type === 'fix' ? ['Root cause'] : [])]) {
    const body = sec(s);
    if (body === null) e.push(`section "## ${s}" missing`);
    else if (!body.trim()) e.push(`section "## ${s}" is empty (write it, or "None.")`);
  }

  const refsOk = (text, where) => {
    for (const g of gIdsIn(text)) if (!gIds.has(g)) e.push(`${where}: ${g} is not in the decisions file`);
    for (const d of decisionIds(text)) {
      if (!dIds.has(d)) e.push(`${where}: ${d} is not a decision of any module (DECISIONS.md or decisions/)`);
      else if (dIds.get(d) !== 'active') e.push(`${where}: ${d} is ${dIds.get(d)}`);
    }
  };

  const acs = (sec('Acceptance criteria') ?? '').split(/\r?\n/).map((l) => /^\s*-\s+\**(AC-\d+)\**[:.]?\s*(.*)$/.exec(l)).filter(Boolean);
  if (sec('Acceptance criteria') !== null && !acs.length) e.push('Acceptance criteria: no "- **AC-1** Given ..., when ..., then ... (G-01)" entries');
  for (const [, id, text] of acs) {
    if (!/\bgiven\b/i.test(text) || !/\bwhen\b/i.test(text) || !/\bthen\b/i.test(text)) e.push(`${id}: must be Given / When / Then`);
    if (!gIdsIn(text).length && !decisionIds(text).length) e.push(`${id}: must cite a G-entry or D-entry`);
    refsOk(text, id);
  }
  const plan = tableRows(sec('Test plan'));
  for (const [, id] of acs) if (!plan.some((r) => r[0] === id)) e.push(`${id}: no row in the Test plan`);
  for (const r of plan) {
    if (!/^AC-\d+$/.test(r[0] ?? '')) e.push(`Test plan row "${r.join(' | ').slice(0, 50)}": first column must be an AC id`);
    else if (!acs.some(([, id]) => id === r[0])) e.push(`Test plan: ${r[0]} is not an acceptance criterion`);
    if (!['unit', 'component', 'manual'].includes((r[1] ?? '').toLowerCase())) e.push(`Test plan ${r[0]}: Level must be unit, component or manual`);
    if (!r[2] || !r[3]) e.push(`Test plan ${r[0]}: File and Proof are required`);
  }

  if (type === 'fix') {
    const rc = sec('Root cause') ?? '';
    if (!/[\w./\\-]+\.\w+:\d+/.test(rc)) e.push('Root cause: cite code evidence as path:line');
    if (!gIdsIn(rc).length) e.push('Root cause: cite the G-entry where the user confirmed it');
    refsOk(rc, 'Root cause');
  }
  for (const line of md.split(/\r?\n/).filter((l) => /workaround/i.test(l))) {
    if (!gIdsIn(line).length || !/follow-up/i.test(line)) e.push(`workaround line "${line.trim().slice(0, 60)}": must cite its G-entry and name the follow-up`);
  }
  for (const r of (sec('Rules in play') ?? '').match(/R-\d{3,}/g) ?? []) if (!rIds.has(r)) e.push(`Rules in play: ${r} is not in docs/CODING_RULES.md`);
  return e;
}

if (isMain(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const root = findRoot();
  try {
    const { config, errors } = loadConfig(root);
    if (errors.length) throw new Error(`eh.config.json is invalid (${errors[0]})`);
    const state = loadState(root);
    const paths = runPaths(root, config, state);
    if (!paths.decisions) throw new Error('state has no primary module yet');
    const decisions = existsSync(paths.decisions) ? readFileSync(paths.decisions, 'utf8') : null;
    let errs;
    if (args.small) {
      const r = smallRunOf(root, config, state);
      process.stdout.write(r.small ? 'small run: yes (design review may be skipped)\n' : `small run: no (${r.why.join('; ')})\n`);
      process.exit(0);
    }
    if (args.decisions) {
      if (decisions === null) throw new Error(`${paths.decisions} not found`);
      errs = checkDecisionsFile(decisions, checklistItems(config, root), { final: args.final === true });
    } else {
      if (!existsSync(paths.design)) throw new Error(`${paths.design} not found`);
      const rulesFile = join(root, 'docs', 'CODING_RULES.md');
      errs = checkDesignFile(readFileSync(paths.design, 'utf8'), {
        type: state.type,
        gIds: new Set(gEntries(decisions ?? '').map((g) => g.id)),
        dIds: decisionStatuses(root, config, [state.modules?.primary, ...(state.modules?.others ?? [])].filter(Boolean)),
        rIds: new Set(existsSync(rulesFile) ? readFileSync(rulesFile, 'utf8').match(/^## (R-\d{3,})/gm)?.map((x) => x.slice(3)) ?? [] : []),
      });
    }
    if (errs.length) fail(`${errs.length} problem(s):\n${errs.map((x) => `  - ${x}`).join('\n')}`);
    process.stdout.write('OK\n');
  } catch (err) {
    fail(`check-design: ${err.message}`);
  }
}
