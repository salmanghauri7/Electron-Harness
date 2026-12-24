// ESLint effective-config helpers (legacy .eslintrc and flat config both answer --print-config).
// Usage: eslint-check.mjs rules <file>                 -> effective rules JSON for that file
//        eslint-check.mjs compare <before.json> <after.json> -> exit 1 if a rule was removed or weakened
import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { fail, findRoot, isMain } from './lib.mjs';

const SEV = { off: 0, warn: 1, error: 2, 0: 0, 1: 1, 2: 2 };

export function effectiveRules(root, file) {
  const out = execSync(`npx --no-install eslint --print-config "${file}"`, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  return JSON.parse(out).rules ?? {};
}

const norm = (v) => {
  const arr = Array.isArray(v) ? v : [v];
  return { sev: SEV[arr[0]] ?? 0, opts: arr.slice(1) };
};
export const severity = (v) => norm(v).sev;

// A rule is kept when its severity did not drop and every option entry it had is still present.
export function compareRules(before, after) {
  const problems = [];
  for (const [name, val] of Object.entries(before)) {
    const b = norm(val);
    if (b.sev === 0) continue;
    if (!(name in after)) { problems.push(`${name}: removed`); continue; }
    const a = norm(after[name]);
    if (a.sev < b.sev) problems.push(`${name}: severity dropped ${b.sev} -> ${a.sev}`);
    const flat = (opts) => opts.flatMap((o) => (o && typeof o === 'object' && !Array.isArray(o) ? Object.values(o).flat() : [o]).map((x) => JSON.stringify(x)));
    const have = new Set(flat(a.opts));
    for (const entry of flat(b.opts)) if (!have.has(entry)) problems.push(`${name}: option entry lost ${entry.slice(0, 120)}`);
  }
  return problems;
}

if (isMain(import.meta.url)) {
  const [cmd, a, b] = process.argv.slice(2);
  try {
    if (cmd === 'rules' && a) process.stdout.write(`${JSON.stringify(effectiveRules(findRoot(), a), null, 2)}\n`);
    else if (cmd === 'compare' && a && b) {
      const problems = compareRules(JSON.parse(readFileSync(a, 'utf8')), JSON.parse(readFileSync(b, 'utf8')));
      if (problems.length) fail(`ESLint rules weakened:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
      process.stdout.write('no rule removed or weakened\n');
    } else fail('usage: eslint-check.mjs rules <file> | compare <before.json> <after.json>');
  } catch (err) {
    fail(`eslint-check: ${err.message}`);
  }
}
