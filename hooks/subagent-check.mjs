// SubagentStop: an eh agent may stop only when its required output exists and is valid.
// Exit 2 sends the reason back and the agent continues. Second stop (stop_hook_active) is let through;
// the orchestrator then sees the missing artifact and retries once.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { readPayload, hookContext } from './context.mjs';
import { runPaths, changedFiles } from '../scripts/lib.mjs';
import { checkReview, checklistIds } from '../scripts/check-review.mjs';
import { checkModuleDocs, forbiddenDecisionChanges } from '../scripts/check-docs.mjs';

const payload = await readPayload();
const agent = (payload.agent_type ?? '').replace(/^eh:/, '');
if (!payload.agent_type?.startsWith('eh:eh-') || payload.stop_hook_active) process.exit(0);
const ctx = hookContext(payload);
if (!ctx) process.exit(0);

const msg = payload.last_assistant_message ?? '';
const result = /RESULT:\s*([a-z-]+)/.exec(msg)?.[1];
const p = runPaths(ctx.root, ctx.config, ctx.state);
const n = ctx.state.rounds.implement;
const problems = [];
const needResult = (allowed) => { if (!allowed.includes(result)) problems.push(`end your final message with a line "RESULT: <${allowed.join('|')}>"`); };

if (agent === 'eh-test-writer') {
  needResult(['done', 'untestable']);
  // On re-entry red.md already exists; it must be rewritten after the run last entered TESTS_FIRST.
  const entered = Date.parse(ctx.state.phase_history.at(-1).at);
  if (!existsSync(p.red)) problems.push(`write ${p.red} (per-AC red evidence)`);
  else if (statSync(p.red).mtimeMs < entered) problems.push(`${p.red} is from an earlier pass; update it with this pass's red evidence`);
} else if (agent === 'eh-implementer') {
  needResult(['done', 'test-dispute', 'design-gap', 'stuck']);
  const notes = p.implNotes(n);
  if (!existsSync(notes)) problems.push(`write ${notes} (at most 30 lines)`);
  else if (readFileSync(notes, 'utf8').trim().split(/\r?\n/).length > 30) problems.push(`${notes} is over 30 lines; shorten it`);
} else if (agent === 'eh-code-reviewer') {
  needResult(['approve', 'changes-required']);
  const report = p.codeReview(n);
  if (!existsSync(report)) problems.push(`write ${report}`);
  else {
    const ids = existsSync(p.checklist) ? checklistIds(readFileSync(p.checklist, 'utf8')) : [];
    const { errors } = checkReview(readFileSync(report, 'utf8'), ids);
    problems.push(...errors.map((e) => `${report}: ${e}`));
  }
} else if (agent === 'eh-docs-updater') {
  needResult(['done']);
  const mods = [ctx.state.modules.primary, ...ctx.state.modules.others, ...ctx.state.modules.new].filter(Boolean);
  for (const m of mods) problems.push(...checkModuleDocs(ctx.root, ctx.config.modules[m].docs));
  // DECISIONS.md is frozen and every run writes only its own decisions/<run-id>.md, in every module.
  let changed = null;
  try { changed = changedFiles(ctx.root, 'HEAD', { bothSides: true }); } catch { /* not a git checkout: nothing to compare */ }
  if (changed) for (const m of Object.values(ctx.config.modules)) problems.push(...forbiddenDecisionChanges(ctx.root, m.docs, ctx.state.id, changed));
} else if (agent === 'eh-design-lens') {
  needResult(['findings', 'no-findings']);
}

if (problems.length) {
  process.stderr.write(`EH: you can't finish yet:\n${problems.map((x) => `- ${x}`).join('\n')}`);
  process.exit(2);
}
process.exit(0);
