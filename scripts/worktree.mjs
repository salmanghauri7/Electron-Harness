// Usage: worktree.mjs create --branch <existing-branch>   -> worktree for the active run, install, move run data
//        worktree.mjs remove <run-id> [--force]           -> remove the worktree and its code index
// The harness never creates branches: the dev creates <branch> first.
import { cpSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fail, findRoot, runDir, ehDir, runCmd, parseArgs, isMain } from './lib.mjs';
import { loadConfig } from './check-config.mjs';
import { loadState, setKey } from './state.mjs';
import { cbmStatus } from './deps.mjs';

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

export function worktreePath(root, config, id) {
  const tpl = (config.worktree_dir ?? '../{repo}-worktrees').replace('{repo}', basename(root));
  return resolve(root, tpl, id);
}

export function create(root, config, branch) {
  const state = loadState(root);
  if (!branch) throw new Error('--branch <name> is required (create the branch yourself first)');
  try { git(root, ['rev-parse', '--verify', `refs/heads/${branch}`]); } catch { throw new Error(`branch ${branch} does not exist; create it first (the harness never creates branches)`); }
  const path = worktreePath(root, config, state.id);
  if (existsSync(path)) throw new Error(`${path} already exists`);
  git(root, ['worktree', 'add', path, branch]);
  const steps = [];
  for (const key of ['install', 'postinstall']) {
    if (!config.commands[key]) continue;
    const r = runCmd(config.commands[key], path);
    steps.push(`${key}: exit ${r.code} in ${Math.round(r.ms / 1000)}s`);
    if (r.code !== 0) throw new Error(`${key} failed in the worktree (${path}); the run stays here. Last output:\n${r.out.trim().split(/\r?\n/).slice(-15).join('\n')}`);
  }
  setKey(root, 'worktree', path);
  setKey(root, 'base_commit', git(path, ['rev-parse', 'HEAD']));
  cpSync(runDir(root, state.id), runDir(path, state.id), { recursive: true });
  writeFileSync(join(ehDir(path), 'active'), `${state.id}\n`);
  rmSync(runDir(root, state.id), { recursive: true, force: true });
  rmSync(join(ehDir(root), 'active'), { force: true });
  return { path, steps };
}

export function remove(root, config, id, force) {
  const path = worktreePath(root, config, id);
  if (existsSync(path)) git(root, ['worktree', 'remove', ...(force ? ['--force'] : []), path]);
  const cbm = cbmStatus();
  let index = 'no code index found';
  if (cbm.command) {
    try {
      const list = execFileSync(cbm.command, ['cli', '--format', 'json', 'list_projects'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      const want = path.replace(/\\/g, '/').toLowerCase();
      const proj = (JSON.parse(list).projects ?? []).find((p) => (p.root_path ?? '').toLowerCase() === want);
      if (proj) { execFileSync(cbm.command, ['cli', 'delete_project', JSON.stringify({ project: proj.name })], { stdio: 'ignore' }); index = `code index ${proj.name} deleted`; }
    } catch { index = 'code index lookup failed; delete it with list_projects / delete_project'; }
  }
  return { path, index };
}

if (isMain(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const root = findRoot();
  try {
    const { config, errors } = loadConfig(root);
    if (errors.length) throw new Error(`eh.config.json is invalid (${errors[0]})`);
    if (args._[0] === 'create') {
      const { path, steps } = create(root, config, args.branch === true ? '' : args.branch);
      process.stdout.write(`worktree ready: ${path}\n${steps.join('\n')}\nNext: open Claude Code in that folder and run /eh:resume. This session's hooks, project and code index still point here.\n`);
    } else if (args._[0] === 'remove' && args._[1]) {
      const r = remove(root, config, args._[1], args.force === true);
      process.stdout.write(`worktree removed: ${r.path}\n${r.index}\n`);
    } else fail('usage: worktree.mjs create --branch <name> | remove <run-id> [--force]');
  } catch (err) {
    fail(`worktree: ${err.message}`);
  }
}
