// docs/CODING_RULES.md → .eh/runs/<id>/checklist.md for the code reviewer.
// Usage: make-checklist.mjs
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fail, findRoot, runPaths, isMain } from './lib.mjs';
import { loadConfig } from './check-config.mjs';
import { loadState } from './state.mjs';

export function makeChecklist(rulesMd) {
  const rules = rulesMd.split(/^(?=## R-)/m).filter((b) => /^## R-\d{3,}/.test(b)).map((b) => ({
    head: b.split(/\r?\n/)[0].slice(3).trim(),
    applies: /^- Applies to: (.+)$/m.exec(b)?.[1] ?? 'all',
    rule: /^- Rule: (.+)$/m.exec(b)?.[1] ?? '',
    by: /^- Enforced by: (.+)$/m.exec(b)?.[1]?.trim() ?? 'review',
    advisory: /^- Level: advisory\b/m.test(b),
  }));
  const line = (r) => `- [ ] ${r.head} (${r.applies}${r.advisory ? ', advisory' : ''}): ${r.rule}`;
  // "eslint:x + review": lint catches part, so the reviewer still checks it.
  const lint = rules.filter((r) => r.by.startsWith('eslint:') && !/\breview\b/.test(r.by));
  const review = rules.filter((r) => !lint.includes(r));
  return [
    '# Review checklist',
    '',
    'Give every R-id below its own line in the report: pass, fail or n/a, with file:line evidence for each fail. A missing R-id fails the report check. Breaking an advisory rule is minor; breaking any other rule is major.',
    '',
    '## Always',
    '- [ ] Every acceptance criterion is implemented, and its test asserts behaviour, not implementation details.',
    '- [ ] No test was weakened (locks verified; no skipped, loosened or deleted assertions).',
    '- [ ] Scope: no change outside the design\'s implementation plan.',
    '- [ ] Slop: no duplicate of an existing helper, no dead code, no unneeded abstraction, no comment that restates the code.',
    '- [ ] Every state the design lists (empty, loading, error, ...) is handled.',
    '- [ ] Electron process boundaries and security hold (see the rules below).',
    '',
    `## Review rules (${review.length})`,
    ...review.map((r) => (r.by.startsWith('eslint:') ? `${line(r)} [${r.by}: lint catches part, check the rest]` : line(r))),
    '',
    `## ESLint-enforced rules (${lint.length}; the gate checks these, confirm no disable comments were added)`,
    ...lint.map((r) => `${line(r)} [${r.by}]`),
    '',
  ].join('\n');
}

if (isMain(import.meta.url)) {
  const root = findRoot();
  try {
    const { config, errors } = loadConfig(root);
    if (errors.length) throw new Error(`eh.config.json is invalid (${errors[0]})`);
    const rules = join(root, 'docs', 'CODING_RULES.md');
    if (!existsSync(rules)) throw new Error('docs/CODING_RULES.md not found');
    const out = runPaths(root, config, loadState(root)).checklist;
    writeFileSync(out, makeChecklist(readFileSync(rules, 'utf8')));
    process.stdout.write(`wrote ${out}\n`);
  } catch (err) {
    fail(`make-checklist: ${err.message}`);
  }
}
