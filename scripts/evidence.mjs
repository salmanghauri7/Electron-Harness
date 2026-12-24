// Evidence a phase change needs, checked by `state.mjs transition` before the state machine moves.
// transition() checks only the order of phases; this checks that the work the phase files ask for exists.
// The user's "Accept as-is" (state.mjs override gate-fail | review-findings) for the current implement round accepts a failed gate or
// the review's blocker and major findings; the gate result and the review report must still exist.
import { existsSync, readFileSync } from 'node:fs';
import { frontMatter, readJson, runPaths, worktreeTree, treeDiff, matchesGlobs } from './lib.mjs';
import { LINTABLE } from './checks.mjs';
import { checkReview, checklistIds } from './check-review.mjs';
import { checkDecisionsFile, checklistItems } from './check-design.mjs';

const firstOf = (errors) => `${errors[0]}${errors.length > 1 ? ` (and ${errors.length - 1} more)` : ''}`;

// A passing gate is evidence only for the code it checked: source and test files that differ between the gate's tree
// and the working tree now. Empty when the gate has no tree or git can't compare (then nothing is known to differ).
export function changedSinceGate(root, config, gate) {
  if (!gate?.tree) return [];
  try {
    const now = worktreeTree(root);
    if (now === gate.tree) return [];
    const tests = [...config.tests.unit, ...(config.tests.support ?? [])];
    return treeDiff(root, gate.tree, now).filter((f) => LINTABLE.test(f) || matchesGlobs(f, tests));
  } catch { return []; }
}
const listed = (files) => `${files.slice(0, 5).join(', ')}${files.length > 5 ? `, and ${files.length - 5} more` : ''}`;

// Returns what is missing for state.phase -> to, each with the command or phase file that produces it. Empty: go ahead.
export function evidenceProblems(root, config, state, to) {
  const p = runPaths(root, config, state);
  const n = state.rounds.implement;
  const d = state.rounds.design_review;
  const read = (f) => (f && existsSync(f) ? readFileSync(f, 'utf8') : null);
  const accepted = (kind) => state.overrides.some((o) => o.kind === kind && o.round === n);
  const step = `${state.phase} -> ${to}`;
  const out = [];

  if (step === 'GRILL -> DRAFT') {
    const md = read(p.decisions);
    const errors = md === null ? [] : checkDecisionsFile(md, checklistItems(config, root), { final: true });
    if (md === null) out.push(`no decisions file (${p.decisions ?? 'no primary module yet'}): write it in GRILL (grill.md)`);
    else if (errors.length) out.push(`the decisions file fails the final check: ${firstOf(errors)}. Run check-design.mjs --decisions --final`);
  }

  if (step === 'DESIGN_REVIEW -> RESOLVE' || step === 'RESOLVE -> APPROVAL') {
    const md = read(p.designReview(d));
    const r = md === null ? null : checkReview(md);
    if (!r) out.push(`no design-r${d}.md for design review round ${d}: merge the reviewers' findings into it (design-review.md)`);
    else if (r.errors.length) out.push(`design-r${d}.md: ${firstOf(r.errors)}. Run check-review.mjs on it and fix the report`);
    else if (to === 'APPROVAL' && r.summary.unresolved) out.push(`design-r${d}.md has ${r.summary.unresolved} finding(s) without a Resolution: resolve each one (resolve-approve.md)`);
  }

  if (step === 'APPROVAL -> TESTS_FIRST') {
    const status = frontMatter(read(p.design) ?? '')?.status;
    if (status !== 'approved') out.push(`the design is not approved (front matter status: ${status || 'none'}): set status approved when the user approves it (resolve-approve.md)`);
  }

  if (step === 'TESTS_FIRST -> IMPLEMENT') {
    if (!existsSync(p.baseline)) out.push('no baseline.json in the run folder: run baseline.mjs');
    if (!existsSync(p.locks)) out.push('no locks.json in the run folder: run locks.mjs lock (locks.mjs lock --no-tests when every AC is manual)');
  }

  // An override accepts a failed result the user saw; it never stands in for a result that does not exist.
  if (step === 'GATE -> CODE_REVIEW') {
    const gate = existsSync(p.gate(n)) ? readJson(p.gate(n)) : null;
    if (!gate) out.push(`no gate-r${n}.json for implement round ${n}: run gate.mjs${accepted('gate-fail') ? ' (a gate-fail override accepts a failed gate; it does not replace a gate run)' : ''}`);
    else if (!gate.pass) { if (!accepted('gate-fail')) out.push(`gate-r${n}.json failed with ${gate.new_failures?.length ?? 0} new failure(s): go back to IMPLEMENT, or log the user's acceptance with state.mjs override gate-fail "<reason>"`); }
    else if (!accepted('gate-fail')) {
      const files = changedSinceGate(root, config, gate);
      if (files.length) out.push(`the working tree changed since gate-r${n}.json (${listed(files)}): run gate.mjs again`);
    }
  }

  // CODE_REVIEW -> DOCS_UPDATE in a feature or fix run, CODE_REVIEW -> REPLIES in a pr-fix run.
  if (state.phase === 'CODE_REVIEW' && ['DOCS_UPDATE', 'REPLIES'].includes(to)) {
    const md = read(p.codeReview(n));
    const r = md === null ? null : checkReview(md, checklistIds(read(p.checklist) ?? ''));
    if (!r) out.push(`no code-r${n}.md for implement round ${n}: spawn eh-code-reviewer (code-review.md)${accepted('review-findings') ? ' (a review-findings override accepts findings; it does not replace the review)' : ''}`);
    else if (r.errors.length) out.push(`code-r${n}.md: ${firstOf(r.errors)}. Run check-review.mjs on it; the reviewer fixes the report`);
    else if (r.summary.blocker + r.summary.major && !accepted('review-findings')) out.push(`code-r${n}.md has ${r.summary.blocker} blocker and ${r.summary.major} major finding(s): go back to IMPLEMENT, or log the user's acceptance with state.mjs override review-findings "<reason>"`);
    // The review approved the code the gate passed; a change after it was neither gated nor reviewed.
    const gate = !accepted('review-findings') && !accepted('gate-fail') && existsSync(p.gate(n)) ? readJson(p.gate(n)) : null;
    const files = gate?.pass ? changedSinceGate(root, config, gate) : [];
    if (files.length) out.push(`the working tree changed since gate-r${n}.json (${listed(files)}): go back to IMPLEMENT so the change is gated and reviewed again`);
  }
  return out;
}
