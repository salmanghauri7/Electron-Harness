// Cheap git helpers for the code-index freshness check. No MCP calls here —
// the orchestrator makes those (check_index_coverage, index_repository) because
// it has the MCP tools in hand. This script only does: read stored commit,
// list changed files since then, record a new stored commit.
//
// Usage:
//   index-check.mjs read    # prints the stored commit (empty line if none)
//   index-check.mjs diff    # prints JSON: {stored, head, changed: [paths...]}
//                           # stored null, or stored === head  -> changed is []
//                           # stored set but unreachable (rebase/drop) -> changed is null
//   index-check.mjs record  # writes current HEAD to .eh/index-commit
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fail, findRoot, isMain, ehDir } from './lib.mjs';

const commitFile = (root) => join(ehDir(root), 'index-commit');

function head(root) {
  try { return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(); }
  catch { return null; }
}

export function readStored(root) {
  const file = commitFile(root);
  if (!existsSync(file)) return null;
  const v = readFileSync(file, 'utf8').trim();
  return v || null;
}

export function diff(root) {
  const h = head(root);
  const stored = readStored(root);
  if (!h || !stored || stored === h) return { stored, head: h, changed: [] };
  try {
    const out = execFileSync('git', ['-c', 'core.quotePath=false', 'diff', '--name-only', `${stored}..${h}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { stored, head: h, changed: out.split('\n').filter(Boolean) };
  } catch { return { stored, head: h, changed: null }; }
}

export function record(root) {
  const h = head(root);
  if (!h) return null;
  const file = commitFile(root);
  mkdirSync(ehDir(root), { recursive: true });
  writeFileSync(file, `${h}\n`);
  return h;
}

if (isMain(import.meta.url)) {
  const cmd = process.argv[2];
  const root = findRoot();
  try {
    if (cmd === 'read') {
      process.stdout.write(`${readStored(root) ?? ''}\n`);
    } else if (cmd === 'diff') {
      process.stdout.write(`${JSON.stringify(diff(root), null, 2)}\n`);
    } else if (cmd === 'record') {
      const h = record(root);
      process.stdout.write(h ? `index-commit set to ${h}\n` : 'not a git repo; nothing recorded\n');
    } else {
      throw new Error('usage: index-check.mjs read|diff|record');
    }
  } catch (err) {
    fail(`index-check: ${err.message}`);
  }
}
