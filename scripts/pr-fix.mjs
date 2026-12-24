// PR review comments -> a pr-fix run (TRIAGE -> SPEC -> [TESTS_FIRST] -> IMPLEMENT -> GATE -> CODE_REVIEW -> REPLIES).
// Usage:
//   pr-fix.mjs start <pr-number> [--worktree] [--all]
//       Checks the branch and working tree, fetches the PR's unresolved review threads with gh, and starts the run at TRIAGE.
//       Review summaries and conversation comments count only when newer than the PR's last commit (--all: every one).
//   pr-fix.mjs check triage|spec|replies
//       Validates the run's triage.md, spec.md or replies.md and prints a JSON summary the phase files branch on.
// Never pushes, comments on GitHub, switches or creates branches: replies are drafted for the dev to post.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fail, findRoot, frontMatter, runDir, runPaths, parseArgs, activeRunId, writeJson, isMain } from './lib.mjs';
import { loadConfig } from './check-config.mjs';
import { initRun, loadState, setKey } from './state.mjs';
import { sectionsByPrefix } from './check-design.mjs';
import { getProvider } from './providers/index.mjs';

export const KINDS = ['minor', 'bug', 'test', 'rework', 'question', 'info'];
const VERDICTS = ['valid', 'wrong', 'unclear'];
const ACTIONS = ['fix', 'follow-up', 'reply', 'skip', 'none'];
const REPLY_STATUS = ['fixed', 'not-changed', 'follow-up', 'answered'];
const TRIAGE_COLS = ['C', 'Location', 'Kind', 'Verdict', 'Action', 'Plan', 'Note', 'Agreed'];
const SPEC_SECTIONS = ['Comments', 'Acceptance criteria', 'Test plan', 'Test changes', 'Detailed Implementation Plan', 'Non-Goals', 'Rules in play'];
const PLAN_COLS = ['AC', 'Level', 'File', 'Proof', 'Expect'];

const git = (root, args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const gitOk = (root, args) => { try { git(root, args); return true; } catch { return false; } };

// Fetch the PR through the configured provider (github, gitlab, ...). Tests may pass
// a stub provider directly; otherwise we pick one from eh.config.json.
export function fetchPr(root, number, provider) {
  return (provider ?? getProvider(loadConfig(root).config ?? {})).fetchPr(root, number);
}

// Pure: GitHub data -> numbered comments C-1..C-n. Inline threads that are unresolved, sorted by file and line;
// then review summaries and conversation comments by others, newer than the last commit unless `all`.
export function collectComments({ pr, threads, reviews, conversation }, { all = false } = {}) {
  const prAuthor = pr.author?.login;
  const lastCommit = pr.commits?.at(-1)?.committedDate ?? null;
  const fresh = (at) => all || !lastCommit || at > lastCommit;
  const login = (a) => a?.login ?? 'ghost';
  const inline = threads.filter((t) => !t.isResolved && t.comments.nodes.length).map((t) => {
    const [head, ...rest] = t.comments.nodes;
    return {
      kind: 'inline', path: t.path, line: t.line ?? t.originalLine ?? null, outdated: Boolean(t.isOutdated),
      author: login(head.author), body: head.body.trim(), url: head.url, at: head.createdAt, thread_id: t.id, comment_id: head.databaseId,
      replies: rest.map((c) => ({ author: login(c.author), body: c.body.trim(), at: c.createdAt })),
    };
  }).sort((a, b) => a.path.localeCompare(b.path) || (a.line ?? 0) - (b.line ?? 0));
  const byOthers = (c) => c.body?.trim() && login(c.author) !== prAuthor;
  const top = [
    ...reviews.filter((r) => byOthers(r)).map((r) => ({ kind: 'review', state: r.state, author: login(r.author), body: r.body.trim(), url: r.url, at: r.submittedAt, comment_id: r.databaseId })),
    ...conversation.filter((c) => byOthers(c) && c.author?.__typename !== 'Bot').map((c) => ({ kind: 'conversation', author: login(c.author), body: c.body.trim(), url: c.url, at: c.createdAt, comment_id: c.databaseId })),
  ].sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''));
  const kept = top.filter((c) => fresh(c.at));
  return { comments: [...inline, ...kept].map((c, i) => ({ id: `C-${i + 1}`, ...c })), skipped: top.length - kept.length };
}

export function commentsMarkdown(pr, comments, skipped) {
  const where = (c) => (c.kind === 'inline' ? `${c.path}:${c.line ?? '?'}${c.outdated ? ' (outdated: the code moved since)' : ''}` : c.kind === 'review' ? `review summary (${c.state})` : 'conversation');
  const counts = ['inline', 'review', 'conversation'].map((k) => `${comments.filter((c) => c.kind === k).length} ${k}`).join(', ');
  return [
    `# PR #${pr.number}: ${pr.title}`,
    '',
    `${pr.url} · ${pr.headRefName} -> ${pr.baseRefName} · ${comments.length} comment(s): ${counts}${skipped ? `; ${skipped} older review/conversation comment(s) left out (start with --all to include them)` : ''}`,
    '',
    ...comments.flatMap((c) => [
      `## ${c.id} · ${where(c)} · @${c.author}`,
      c.url,
      '',
      c.body,
      ...(c.replies?.length ? ['', 'Replies in the thread:', ...c.replies.map((r) => `- @${r.author}: ${r.body.replace(/\r?\n/g, ' ')}`)] : []),
      '',
    ]),
  ].join('\n');
}

function nextRunId(root, number) {
  let id = `pr-${number}`;
  for (let k = 2; existsSync(runDir(root, id)); k++) id = `pr-${number}-${k}`;
  return id;
}

export function start(root, config, number, { worktree = false, all = false, provider } = {}) {
  if (!/^\d+$/.test(String(number ?? ''))) throw new Error('usage: pr-fix.mjs start <pr-number> [--worktree] [--all]');
  const active = activeRunId(root);
  if (active) throw new Error(`run ${active} is already active in this checkout (/eh:resume or /eh:abort it, or use --worktree from another checkout)`);
  const data = fetchPr(root, number, provider ?? getProvider(config));
  const { pr } = data;
  if (pr.state !== 'OPEN') throw new Error(`PR #${pr.number} is ${pr.state}; only open PRs can be fixed`);

  // The comments refer to the pushed head: the code here must contain it.
  const notes = [];
  if (!gitOk(root, ['cat-file', '-e', `${pr.headRefOid}^{commit}`])) throw new Error(`the PR head ${pr.headRefOid.slice(0, 9)} is not in this clone yet. Run \`git fetch\` (and pull ${pr.headRefName}), then start again.`);
  if (worktree) {
    if (!gitOk(root, ['rev-parse', '--verify', `refs/heads/${pr.headRefName}`])) throw new Error(`--worktree needs a local branch ${pr.headRefName}. Create it from the PR (for example \`git branch ${pr.headRefName} origin/${pr.headRefName}\`), then start again. The harness never creates branches.`);
    if (!gitOk(root, ['merge-base', '--is-ancestor', pr.headRefOid, `refs/heads/${pr.headRefName}`])) throw new Error(`local ${pr.headRefName} is behind the PR (or diverged). Update it first.`);
  } else {
    const branch = git(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
    if (!gitOk(root, ['merge-base', '--is-ancestor', pr.headRefOid, 'HEAD'])) {
      throw new Error(branch === pr.headRefName
        ? `${branch} is behind the PR head (or diverged). Pull first, then start again.`
        : `you are on ${branch}, not the PR branch ${pr.headRefName}. Switch to it first (\`git switch ${pr.headRefName}\` or \`gh pr checkout ${pr.number}\`), or use --worktree. The harness never switches branches.`);
    }
    const dirty = git(root, ['status', '--porcelain']).split(/\r?\n/).filter((l) => l && !l.slice(3).startsWith('.eh/'));
    if (dirty.length) throw new Error(`the working tree has changes; commit or stash them first (the gate compares against a clean start):\n${dirty.slice(0, 15).map((l) => `  ${l}`).join('\n')}`);
    const ahead = git(root, ['rev-list', '--count', `${pr.headRefOid}..HEAD`]);
    if (ahead !== '0') notes.push(`note: ${ahead} local commit(s) not pushed to the PR yet; the comments refer to the pushed version.`);
  }

  const { comments, skipped } = collectComments(data, { all });
  if (!comments.length) return { started: false, pr, skipped, notes };

  const wanted = nextRunId(root, pr.number);
  const ticketRe = config.ticket_pattern ? new RegExp(config.ticket_pattern) : null;
  const ticket = ticketRe?.exec(pr.title)?.[0] ?? ticketRe?.exec(pr.headRefName)?.[0] ?? null;
  // initRun may take a free id when an earlier run already has a module decisions file under this one.
  const { id } = initRun(root, { id: wanted, type: 'pr-fix', title: `PR #${pr.number}: ${pr.title}`, ticket, prompt: commentsMarkdown(pr, comments, skipped) });
  if (worktree) setKey(root, 'artifacts.worktree_requested', true);
  setKey(root, 'pr', { number: pr.number, url: pr.url, title: pr.title, head: pr.headRefName, base: pr.baseRefName, head_oid: pr.headRefOid, draft: Boolean(pr.isDraft) });
  writeJson(runPaths(root, config, loadState(root)).comments, { pr: { number: pr.number, url: pr.url, head: pr.headRefName, base: pr.baseRefName }, comments });
  return { started: true, id, pr, comments, skipped, notes };
}

// ---- validators -------------------------------------------------------------------------------------------------

const tableRows = (body) => (body ?? '').split(/\r?\n/).filter((l) => /^\|/.test(l.trim()) && !/^\|\s*:?-/.test(l.trim()))
  .map((l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
const headerOk = (row, cols) => row && row.map((c) => c.toLowerCase()).join('|') === cols.map((c) => c.toLowerCase()).join('|');
const tIds = (md) => new Set([...md.matchAll(/^### (T-\d+) — /gm)].map((m) => m[1]));

// Triage: every comment has exactly one row with a plan, and the dev agreed to each plan (Agreed = a T-entry with
// Source: user). Until status complete, rows may still wait for consent; they are counted as pending.
export function checkTriage(md, commentIds) {
  const e = [];
  const fm = frontMatter(md);
  if (!fm) e.push('front matter (--- run/pr/status ---) missing');
  else {
    for (const k of ['run', 'pr', 'status']) if (!fm[k]) e.push(`front matter: ${k} missing`);
    if (fm.status && !['in-progress', 'complete'].includes(fm.status)) e.push('front matter: status must be in-progress or complete');
  }
  const sec = sectionsByPrefix(md);
  for (const s of ['Comments', 'Decisions', 'Follow-up runs']) if (sec(s) === null) e.push(`section "## ${s}" missing`);
  const all = tableRows(sec('Comments'));
  if (!headerOk(all[0], TRIAGE_COLS)) e.push(`## Comments table columns must be: ${TRIAGE_COLS.join(' | ')}`);
  const rows = all.slice(1);
  const decided = tIds(md);
  const byUser = new Set();
  for (const t of decided) {
    const body = md.slice(md.indexOf(`### ${t} — `)).split(/^#{2,3} /m)[1] ?? '';
    for (const f of ['Question', 'Answer', 'Source']) if (!new RegExp(`^- ${f}: \\S`, 'm').test(body)) e.push(`${t}: "- ${f}:" missing or empty`);
    if (/^- Source: user\s*$/m.test(body)) byUser.add(t);
  }
  const followups = (sec('Follow-up runs') ?? '').split(/\r?\n/).filter((l) => /^- F-\d+/.test(l));
  for (const f of followups) if (!/^- F-\d+ \((C-\d+(, C-\d+)*)\): \S/.test(f)) e.push(`follow-up "${f.slice(0, 40)}" must look like "- F-1 (C-2, C-5): <prompt for /eh:start>"`);
  const inFollowup = new Set(followups.flatMap((f) => f.match(/C-\d+/g) ?? []));
  const seen = new Map();
  const summary = { fix: { minor: 0, bug: 0, test: 0 }, 'follow-up': 0, reply: 0, skip: 0, none: 0, unclear: 0, pending: 0, followups: followups.length };
  for (const [c, loc, kind, verdict, action, plan = '', note = '', agreed = ''] of rows) {
    if (!/^C-\d+$/.test(c ?? '')) { e.push(`row "${(c ?? '').slice(0, 20)}": first column must be a C-id`); continue; }
    if (seen.has(c)) e.push(`${c}: more than one row`);
    seen.set(c, true);
    if (!commentIds.includes(c)) e.push(`${c}: not a comment of this PR (see pr-comments.json)`);
    if (!loc) e.push(`${c}: Location is empty (path:line, or "review" / "conversation")`);
    if (!KINDS.includes(kind)) e.push(`${c}: Kind must be ${KINDS.join(', ')}`);
    if (!VERDICTS.includes(verdict)) e.push(`${c}: Verdict must be ${VERDICTS.join(', ')}`);
    if (!ACTIONS.includes(action)) { e.push(`${c}: Action must be ${ACTIONS.join(', ')}`); continue; }
    if (!plan) e.push(`${c}: Plan is empty (how this comment will be handled, in one line)`);
    const refs = `${note} ${agreed}`.match(/T-\d+/g) ?? [];
    for (const t of refs) if (!decided.has(t)) e.push(`${c}: ${t} is not in ## Decisions`);
    const userDecided = refs.some((t) => byUser.has(t));
    if (!agreed) summary.pending++;
    else if (!/^T-\d+$/.test(agreed) || !byUser.has(agreed)) e.push(`${c}: Agreed must be the T-id where the user agreed to the plan (Source: user)`);
    if (verdict === 'unclear') summary.unclear++;
    if (verdict === 'wrong' && !userDecided) e.push(`${c}: verdict wrong needs the user's decision (a T-id in Note or Agreed)`);
    if (action === 'skip' && !userDecided) e.push(`${c}: skip needs the user's decision (a T-id in Note or Agreed); never drop a comment silently`);
    if (action === 'fix' && !['minor', 'bug', 'test'].includes(kind)) e.push(`${c}: only minor, bug and test comments are fixed here; ${kind} goes to ${kind === 'rework' ? 'follow-up' : 'reply'}`);
    if (kind === 'rework' && !['follow-up', 'skip'].includes(action)) e.push(`${c}: rework needs a design: Action follow-up (or skip by the user's decision)`);
    if (kind === 'question' && !['reply', 'skip'].includes(action)) e.push(`${c}: a question gets Action reply (a question that asks for a change is minor or bug)`);
    if ((kind === 'info') !== (action === 'none')) e.push(`${c}: Action none is for info comments only (approval, praise, FYI), and info gets none`);
    if (action === 'follow-up' && !inFollowup.has(c)) e.push(`${c}: Action follow-up but no F-item under ## Follow-up runs names it`);
    if (action === 'fix' && KINDS.includes(kind) && kind in summary.fix) summary.fix[kind]++;
    else if (action in summary) summary[action]++;
  }
  for (const c of commentIds) if (!seen.has(c)) e.push(`${c}: no row (every comment gets one)`);
  if (fm?.status === 'complete' && summary.unclear) e.push(`${summary.unclear} comment(s) still unclear: ask the user, record a T-entry, set valid or wrong`);
  if (fm?.status === 'complete' && summary.pending) e.push(`${summary.pending} comment(s) without the user's consent to the plan (Agreed is empty): ask before closing the triage`);
  return { errors: e, summary };
}

// Spec: the comments to fix, quoted, with what changes; bug and test comments become ACs with an expected red/green.
export function checkSpec(md, { fixIds = new Map(), rIds = new Set() } = {}) {
  const e = [];
  const fm = frontMatter(md);
  if (!fm) e.push('front matter (--- run/type/pr/status ---) missing');
  else {
    for (const k of ['run', 'type', 'pr', 'status']) if (!fm[k]) e.push(`front matter: ${k} missing`);
    if (fm.type && fm.type !== 'pr-fix') e.push('front matter: type must be pr-fix');
    if (fm.status && !['ready', 'amended'].includes(fm.status)) e.push('front matter: status must be ready or amended');
  }
  const sec = sectionsByPrefix(md);
  for (const s of SPEC_SECTIONS) {
    const body = sec(s);
    if (body === null) e.push(`section "## ${s}" missing`);
    else if (!body.trim()) e.push(`section "## ${s}" is empty (write it, or "None.")`);
  }
  // ### C-3 — bug — src/x.ts:42
  const comments = new Map();
  const cBody = sec('Comments') ?? '';
  for (const m of cBody.matchAll(/^### (C-\d+) — (\w+) — (.+)$/gm)) {
    const rest = cBody.slice(m.index + m[0].length).split(/^### /m)[0];
    comments.set(m[1], m[2]);
    if (!['minor', 'bug', 'test'].includes(m[2])) e.push(`${m[1]}: kind must be minor, bug or test`);
    if (!/^> \S/m.test(rest)) e.push(`${m[1]}: quote the reviewer's comment ("> ...")`);
    if (!/^Change: \S/m.test(rest)) e.push(`${m[1]}: "Change: <what changes>" missing`);
  }
  for (const [c, kind] of fixIds) {
    if (!comments.has(c)) e.push(`${c}: triage says fix, but ## Comments has no "### ${c} — ${kind} — <location>"`);
    else if (comments.get(c) !== kind) e.push(`${c}: kind ${comments.get(c)} here but ${kind} in triage`);
  }
  for (const c of comments.keys()) if (fixIds.size && !fixIds.has(c)) e.push(`${c}: in the spec but triage does not mark it fix`);

  const acs = (sec('Acceptance criteria') ?? '').split(/\r?\n/).map((l) => /^\s*-\s+\**(AC-\d+)\**[:.]?\s*(.*)$/.exec(l)).filter(Boolean);
  const acComments = new Map();
  for (const [, id, text] of acs) {
    if (!/\bgiven\b/i.test(text) || !/\bwhen\b/i.test(text) || !/\bthen\b/i.test(text)) e.push(`${id}: must be Given / When / Then`);
    const cs = text.match(/C-\d+/g) ?? [];
    if (!cs.length) e.push(`${id}: must cite the comment it comes from (C-n)`);
    for (const c of cs) if (!comments.has(c)) e.push(`${id}: ${c} is not under ## Comments`);
    acComments.set(id, cs);
  }
  const all = tableRows(sec('Test plan'));
  const plan = all.length && headerOk(all[0], PLAN_COLS) ? all.slice(1) : [];
  if (acs.length && !plan.length) e.push(`Test plan: table with columns ${PLAN_COLS.join(' | ')} missing`);
  for (const [, id] of acs) if (!plan.some((r) => r[0] === id)) e.push(`${id}: no row in the Test plan`);
  let tests = false;
  for (const [ac, level = '', file, proof, expect = ''] of plan) {
    if (!acComments.has(ac)) { e.push(`Test plan: ${ac} is not an acceptance criterion`); continue; }
    const lv = level.toLowerCase();
    if (!['unit', 'component', 'manual'].includes(lv)) e.push(`Test plan ${ac}: Level must be unit, component or manual`);
    if (!file || !proof) e.push(`Test plan ${ac}: File and Proof are required`);
    if (lv === 'manual') continue;
    tests = true;
    if (!['red', 'green'].includes(expect)) e.push(`Test plan ${ac}: Expect must be red (shows the bug before the fix) or green (passes on today's code)`);
    if (expect === 'green' && acComments.get(ac).some((c) => comments.get(c) === 'bug')) e.push(`Test plan ${ac}: a bug's test must be red before the fix`);
  }
  const testChanges = (sec('Test changes') ?? '').split(/\r?\n/).filter((l) => /^- C-\d+/.test(l));
  for (const l of testChanges) if (!/^- C-\d+: `[^`]+`: \S/.test(l)) e.push(`Test changes "${l.slice(0, 40)}" must look like "- C-4: \`path/to/x.test.ts\`: <change>"`);
  if (testChanges.length) tests = true;
  const plannedBody = sec('Detailed Implementation Plan') ?? '';
  const planCites = new Set(plannedBody.match(/C-\d+/g) ?? []);
  const files = new Set([...plannedBody.matchAll(/`([^`\s]+)`/g)].map((m) => m[1]).filter((f) => /[/\\]/.test(f) && /\.[A-Za-z0-9]+$/.test(f)));
  for (const [c, kind] of comments) {
    const cited = [...acComments.values()].some((cs) => cs.includes(c));
    if (kind === 'bug' && !cited) e.push(`${c}: a bug needs an AC with a red test (or a manual row)`);
    if (kind === 'test' && !cited && !testChanges.some((l) => l.startsWith(`- ${c}:`))) e.push(`${c}: a test comment needs an AC or a line under ## Test changes`);
    if (kind !== 'test' && !planCites.has(c)) e.push(`${c}: not in ## Detailed Implementation Plan (name the file in backticks and the C-id)`);
  }
  for (const r of (sec('Rules in play') ?? '').match(/R-\d{3,}/g) ?? []) if (rIds.size && !rIds.has(r)) e.push(`Rules in play: ${r} is not in docs/CODING_RULES.md`);
  return { errors: e, summary: { comments: comments.size, acs: acs.length, tests, source: files.size > 0, files: [...files] } };
}

// Replies: one drafted answer per comment, so the reviewer hears back on every one. `optional`: info comments (no reply needed).
export function checkReplies(md, commentIds, { optional = [] } = {}) {
  const e = [];
  const seen = new Map();
  for (const m of md.matchAll(/^## (C-\d+) — ([\w-]+)\s*$/gm)) {
    const body = md.slice(m.index + m[0].length).split(/^## /m)[0];
    if (seen.has(m[1])) e.push(`${m[1]}: more than one reply`);
    seen.set(m[1], m[2]);
    if (!REPLY_STATUS.includes(m[2])) e.push(`${m[1]}: status must be ${REPLY_STATUS.join(', ')}`);
    if (!body.replace(/^https?:\S+$/m, '').trim()) e.push(`${m[1]}: reply text is empty`);
  }
  for (const c of commentIds) if (!seen.has(c) && !optional.includes(c)) e.push(`${c}: no "## ${c} — <status>" reply`);
  for (const c of seen.keys()) if (!commentIds.includes(c)) e.push(`${c}: not a comment of this PR`);
  return { errors: e, summary: Object.fromEntries(REPLY_STATUS.map((s) => [s, [...seen.values()].filter((v) => v === s).length])) };
}

// Rows of triage.md's ## Comments table: [C, Location, Kind, Verdict, Action, Note].
const rowsOf = (triageMd) => tableRows(sectionsByPrefix(triageMd)('Comments')).slice(1);

// Fix rows of triage.md as C-id -> kind.
export const fixIdsOf = (triageMd) => new Map(rowsOf(triageMd).filter((r) => r[4] === 'fix').map((r) => [r[0], r[2]]));

if (isMain(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const [cmd, what] = args._;
  const root = findRoot();
  try {
    const { config, errors } = loadConfig(root);
    if (errors.length) throw new Error(`eh.config.json is invalid; run check-config.mjs (${errors[0]})`);
    if (cmd === 'start') {
      const r = start(root, config, what, { worktree: args.worktree === true, all: args.all === true });
      for (const n of r.notes) process.stdout.write(`${n}\n`);
      if (!r.started) {
        process.stdout.write(`PR #${r.pr.number}: no unresolved review comments${r.skipped ? ` (${r.skipped} older review/conversation comment(s) left out; --all includes them)` : ''}. No run started.\n`);
      } else {
        const by = (k) => r.comments.filter((c) => c.kind === k).length;
        process.stdout.write(`run ${r.id} started at TRIAGE: PR #${r.pr.number} "${r.pr.title}", ${r.comments.length} comment(s) (${by('inline')} inline, ${by('review')} review, ${by('conversation')} conversation)${r.skipped ? `; ${r.skipped} older left out (--all)` : ''}\n`);
      }
    } else if (cmd === 'check' && ['triage', 'spec', 'replies'].includes(what)) {
      const state = loadState(root);
      if (state.type !== 'pr-fix') throw new Error(`run ${state.id} is a ${state.type} run, not pr-fix`);
      const p = runPaths(root, config, state);
      const ids = JSON.parse(readFileSync(p.comments, 'utf8')).comments.map((c) => c.id);
      const file = { triage: p.decisions, spec: p.design, replies: p.replies }[what];
      if (!existsSync(file)) throw new Error(`${file} not found`);
      const md = readFileSync(file, 'utf8');
      let r;
      if (what === 'triage') r = checkTriage(md, ids);
      else if (what === 'replies') r = checkReplies(md, ids, { optional: rowsOf(existsSync(p.decisions) ? readFileSync(p.decisions, 'utf8') : '').filter((x) => x[4] === 'none').map((x) => x[0]) });
      else {
        const rules = join(root, 'docs', 'CODING_RULES.md');
        const rIds = new Set(existsSync(rules) ? readFileSync(rules, 'utf8').match(/^## (R-\d{3,})/gm)?.map((x) => x.slice(3)) ?? [] : []);
        r = checkSpec(md, { fixIds: fixIdsOf(existsSync(p.decisions) ? readFileSync(p.decisions, 'utf8') : ''), rIds });
      }
      if (r.errors.length) fail(`pr-fix check ${what}: ${r.errors.length} problem(s):\n${r.errors.map((x) => `  - ${x}`).join('\n')}`);
      process.stdout.write(`OK ${JSON.stringify(r.summary)}\n`);
    } else {
      throw new Error('usage: pr-fix.mjs start <pr-number> [--worktree] [--all] | check triage|spec|replies');
    }
  } catch (err) {
    fail(`pr-fix: ${err.message}`);
  }
}
