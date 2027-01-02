// The gate's typecheck (or lint) on what the run changed so far, for the implementer while it codes: errors on lines
// the run changed, the rule GATE applies. Reads only; writes no run file, so any agent may run it.
// Usage: check-changed.mjs [typecheck|lint]  (default typecheck) -> exit 0 clean, 1 errors on changed lines, 2 could not run
import { findRoot, fail, isMain } from './lib.mjs';
import { loadConfig } from './check-config.mjs';
import { loadState } from './state.mjs';
import { changesOf, lintChanged, typecheckChanged } from './gate.mjs';

async function main() {
  const root = findRoot();
  const check = process.argv[2] ?? 'typecheck';
  try {
    if (!['typecheck', 'lint'].includes(check)) throw new Error(`unknown check "${check}" (typecheck or lint)`);
    const { config, errors } = loadConfig(root);
    if (errors.length) throw new Error(`eh.config.json is invalid (${errors[0]})`);
    const state = loadState(root);
    if (!state.base_commit) throw new Error('no base_commit in state; SETUP records it first');
    const r = await (check === 'lint' ? lintChanged : typecheckChanged)(root, config, changesOf(root, state.base_commit));
    if (r.skipped) { process.stdout.write(`${check}: skipped (no ${check === 'lint' ? 'lint_files' : 'typecheck'} command in eh.config.json)\n`); process.exit(0); }
    const crashed = r.fps.some((fp) => /^(typecheck-crash|typecheck-failed|lint-crash)\|/.test(fp));
    process.stdout.write(`${check}: ${r.fps.length ? `${r.fps.length} error(s) on lines this run changed` : 'clean on the lines this run changed'} (${Math.round(r.ms / 1000)}s; ${r.scope.unchanged_lines} on other lines not checked)\n`);
    for (const fp of r.fps) process.stdout.write(`  ${fp.split('\n')[0]}\n`);
    process.exit(crashed ? 2 : r.fps.length ? 1 : 0);
  } catch (err) {
    fail(`check-changed: ${err.message}`);
  }
}

if (isMain(import.meta.url)) main();
