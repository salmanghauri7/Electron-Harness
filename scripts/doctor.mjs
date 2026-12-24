// Health check. Prints one line per check with a fix; exit 1 if any check FAILS (warnings don't).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execSync, execFileSync } from 'node:child_process';
import { findRoot, readJson, gitFiles, matchesGlobs, isMain, ver, atLeast, pluginVersion, UPDATE_COMMAND } from './lib.mjs';
import { loadConfig, harnessVersionProblem, gateCommandsOf } from './check-config.mjs';
import { checkModuleDocs } from './check-docs.mjs';
import { cbmStatus, CBM } from './deps.mjs';
import { effectiveRules, severity } from './eslint-check.mjs';

export const MIN = { node: '20.0.0', git: '2.40.0', claude: '2.1.326' };

export { atLeast };
const tryRun = (cmd, cwd) => { try { return execSync(cmd, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; } };

// Parses CODING_RULES.md entries: { id, title, applies: [process], enforcedBy }.
export function parseRules(md) {
  return md.split(/^(?=## R-)/m).filter((b) => /^## R-\d{3,}/.test(b)).map((b) => ({
    id: /^## (R-\d{3,})/.exec(b)[1],
    applies: (/^- Applies to: (.+)$/m.exec(b)?.[1] ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    enforcedBy: /^- Enforced by: (.+)$/m.exec(b)?.[1].trim() ?? '',
  }));
}

// Does the command's first program resolve without running it?
function commandResolves(root, cmd) {
  const t = cmd.trim().split(/\s+/);
  if (t[0] === 'npx') {
    const bin = t.slice(1).find((x) => !x.startsWith('-'));
    return ['', '.cmd'].some((ext) => existsSync(join(root, 'node_modules', '.bin', `${bin}${ext}`)));
  }
  if (['yarn', 'npm', 'pnpm'].includes(t[0])) {
    const script = t[1] === 'run' ? t[2] : t[1];
    const builtins = ['install', 'ci', 'i', 'test', 'exec', 'dlx'];
    if (script && !builtins.includes(script) && !script.startsWith('-')) {
      const pkg = existsSync(join(root, 'package.json')) ? readJson(join(root, 'package.json')) : {};
      if (!pkg.scripts?.[script]) return false;
    }
  }
  return tryRun(process.platform === 'win32' ? `where ${t[0]}` : `command -v ${t[0]}`, root) !== null;
}

// Config warnings (unknown keys) and the min_harness_version check. Nothing is added for a key that is absent.
export function configHealth(config, warnings = [], have = pluginVersion()) {
  const out = [];
  for (const w of warnings) out.push({ level: 'warn', name: 'eh.config.json', detail: w, fix: `remove the key, or update the plugin if a newer harness version uses it (${UPDATE_COMMAND})` });
  if (config.min_harness_version !== undefined) {
    const old = harnessVersionProblem(config, have);
    if (old) out.push({ level: 'fail', name: 'harness version', detail: old, fix: `${UPDATE_COMMAND}, then restart Claude Code` });
    else out.push({ level: 'ok', name: `harness ${have} (eh.config.json needs ${config.min_harness_version} or newer)`, detail: '', fix: '' });
  }
  return out;
}

export function runDoctor(root) {
  const results = [];
  const add = (level, name, detail = '', fix = '') => results.push({ level, name, detail, fix });

  // Tools
  const tools = { node: process.version, git: tryRun('git --version'), claude: tryRun('claude --version') };
  for (const [tool, have] of Object.entries(tools)) {
    if (atLeast(have, MIN[tool])) add('ok', `${tool} ${ver(have).join('.')}`);
    else add('fail', `${tool} ${have ? ver(have).join('.') : 'not found'}`, `need >= ${MIN[tool]}`, `install or update ${tool}`);
  }

  // codebase-memory
  const cbm = cbmStatus();
  if (!cbm.registered) add('fail', 'codebase-memory-mcp', 'not registered', 'run /eh:init (it installs the pinned binary)');
  else if (cbm.version !== CBM.version) add('fail', 'codebase-memory-mcp', `version ${cbm.version ?? 'unknown'} at ${cbm.command}, pinned ${CBM.version}`, 'node scripts/deps.mjs install --replace (after the user agrees)');
  else if (!cbm.auto_index) add('fail', 'codebase-memory-mcp auto_index', 'off', `"${cbm.command}" config set auto_index true`);
  else {
    add('ok', `codebase-memory-mcp ${cbm.version}, auto_index on`);
    let listed = '';
    try { listed = execFileSync(cbm.command, ['cli', 'list_projects'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { /* treated as not indexed */ }
    const want = root.replace(/\\/g, '/').toLowerCase();
    if (listed.toLowerCase().split('\n').some((l) => l.trim().split(/\s+/)[1] === want)) add('ok', 'code index present for this checkout');
    else add('warn', 'code index', 'this checkout is not indexed yet', 'it indexes on the next Claude Code session start here (auto_index)');
  }

  // Config
  const { config, errors, warnings } = loadConfig(root);
  if (errors.length) {
    const missing = errors[0].includes('not found');
    add('fail', 'eh.config.json', errors.join('; '), missing ? 'run /eh:init' : 'fix the listed keys, or rerun /eh:init');
    return results;
  }
  add('ok', 'eh.config.json valid');
  results.push(...configHealth(config, warnings));

  for (const [name, cmd] of Object.entries(config.commands)) {
    if (commandResolves(root, cmd)) add('ok', `command ${name} resolves`);
    else add('fail', `command ${name}`, `"${cmd}" does not resolve`, 'install dependencies, or correct commands in eh.config.json');
  }
  for (const [check, cmd] of Object.entries(gateCommandsOf(config))) {
    if (commandResolves(root, cmd)) add('ok', `gate command ${check} resolves`);
    else add('fail', `gate command ${check}`, `"${cmd}" does not resolve`, 'check out a branch that has the gate scripts and install dependencies, or correct gate.command in eh.config.json');
  }

  // AGENTS.md / CLAUDE.md
  const agents = join(root, 'AGENTS.md');
  if (!existsSync(agents)) add('fail', 'AGENTS.md', 'missing', 'run /eh:init');
  else {
    const lines = readFileSync(agents, 'utf8').split(/\r?\n/).length;
    if (lines > 100) add('fail', 'AGENTS.md', `${lines} lines`, 'keep it a map of at most 100 lines; move detail into docs/');
    else add('ok', `AGENTS.md ${lines} lines`);
  }
  const claudeMd = join(root, 'CLAUDE.md');
  if (!existsSync(claudeMd) || readFileSync(claudeMd, 'utf8').trim() !== '@AGENTS.md') add('fail', 'CLAUDE.md', 'must contain exactly @AGENTS.md', 'move its content into AGENTS.md, then set CLAUDE.md to @AGENTS.md');
  else add('ok', 'CLAUDE.md imports AGENTS.md');

  // CODING_RULES eslint enforcement
  const rulesFile = join(root, 'docs', 'CODING_RULES.md');
  if (!existsSync(rulesFile)) add('fail', 'docs/CODING_RULES.md', 'missing', 'run /eh:init');
  else {
    const files = gitFiles(root).filter((f) => /\.(t|j)sx?$/.test(f));
    const cache = {};
    for (const rule of parseRules(readFileSync(rulesFile, 'utf8'))) {
      const m = /^eslint:(\S+)/.exec(rule.enforcedBy);
      if (!m) continue;
      if (!config.commands.lint_files) { add('fail', rule.id, `Enforced by: ${rule.enforcedBy}, but this repo has no ESLint (no lint_files in eh.config.json)`, 'set "Enforced by: review" for this rule'); continue; }
      for (const proc of rule.applies.includes('all') ? Object.keys(config.processes) : rule.applies) {
        const globs = config.processes[proc];
        const sample = globs && files.find((f) => matchesGlobs(f, globs));
        if (!sample) { add('fail', `${rule.id} (${proc})`, 'no source file found for this process', 'check processes globs and "Applies to"'); continue; }
        try { cache[sample] ??= effectiveRules(root, sample); } catch (err) { add('fail', `${rule.id} (${proc})`, `eslint --print-config failed on ${sample}`, String(err.message).split('\n')[0]); continue; }
        const val = cache[sample][m[1]];
        if (!val || severity(val) === 0) add('fail', `${rule.id} (${proc})`, `${m[1]} is not enabled for ${sample}`, 'add the rule (see the Electron preset), or set "Enforced by: review"');
        // Plugin rules (name has a "/") take no custom message, so only restricted-* rules can name the R-id.
        else if (!m[1].includes('/') && !JSON.stringify(val).includes(rule.id)) add('warn', `${rule.id} (${proc})`, `${m[1]} is on, but its message doesn't name ${rule.id}`, 'fine if an existing rule covers it; name the R-id in the message so agents know why');
        else add('ok', `${rule.id} (${proc}) enforced by ${m[1]}`);
      }
    }
  }

  // Test globs must match real files: the path guard and the locks both depend on them.
  {
    const tracked = gitFiles(root);
    for (const g of config.tests.unit) {
      if (tracked.some((f) => matchesGlobs(f, [g]))) add('ok', `tests.unit ${g}`);
      else add('warn', `tests.unit ${g}`, 'matches no file in the repo', 'fix the glob in eh.config.json (ignore if the repo has no tests there yet)');
    }
  }

  // Module docs (missing docs are a warning: runs refuse to start on them anyway)
  for (const [name, mod] of Object.entries(config.modules)) {
    const errs = checkModuleDocs(root, mod.docs);
    const lineRefsOnly = errs.length && errs.every((e) => e.includes('is a line reference'));
    const decisionsOnly = errs.length && errs.every((e) => /\/(DECISIONS\.md|decisions\/[^/]+\.md): /.test(e));
    if (errs.length) add('warn', `docs: ${name}`, errs.join('; '), lineRefsOnly
      ? 'replace each line reference with the file and the name it points at (function, component, hook, constant, IPC channel); fix them in one pull request before the next run touches this module'
      : decisionsOnly
        ? 'fix the decision files by hand, outside a run, in their own commit (no run may edit DECISIONS.md or another run\'s decisions/*.md)'
        : 'write them, or let the docs check draft them at the first run (eh-docs-updater, baseline mode)');
    else add('ok', `docs: ${name}`);
  }

  // Run data ignored, secrets denied
  if (tryRun('git check-ignore -q .eh/x', root) === null) add('fail', '.gitignore', '.eh/ is not ignored', 'add a line ".eh/" to .gitignore');
  else add('ok', '.eh/ ignored by git');
  // Files the whole team needs must not be ignored. --no-index: a rule that hides a file
  // also hides every new file next to it (module docs), even when this one is tracked.
  const shared = ['AGENTS.md', 'CLAUDE.md', 'eh.config.json', 'docs/CODING_RULES.md', '.claude/settings.json',
    ...Object.values(config.modules).map((m) => `${m.docs.replace(/\/$/, '')}/ARCHITECTURE.md`)];
  for (const f of shared) {
    const rule = tryRun(`git check-ignore --no-index -v "${f}"`, root);
    if (rule) add('fail', `${f} ignored by git`, `rule ${rule.trim().split('\t')[0]}`, 'remove or narrow that line in .gitignore: the team needs this file');
  }
  const settingsPath = join(root, '.claude', 'settings.json');
  const deny = existsSync(settingsPath) ? readJson(settingsPath).permissions?.deny ?? [] : [];
  for (const glob of config.secrets) {
    const bare = glob.replace(/^\.\//, '');
    if (deny.some((d) => d.startsWith('Read(') && d.includes(bare))) add('ok', `secret ${glob} denied for Read`);
    else add('fail', `secret ${glob}`, 'no Read deny rule in .claude/settings.json', `add "Read(./${bare})" to permissions.deny`);
  }
  return results;
}

if (isMain(import.meta.url)) {
  const results = runDoctor(findRoot());
  const icon = { ok: '✔', warn: '!', fail: '✘' };
  for (const r of results) {
    process.stdout.write(`${icon[r.level]} ${r.name}${r.detail ? `: ${r.detail}` : ''}\n`);
    if (r.level !== 'ok' && r.fix) process.stdout.write(`    fix: ${r.fix}\n`);
  }
  const fails = results.filter((r) => r.level === 'fail').length;
  const warns = results.filter((r) => r.level === 'warn').length;
  process.stdout.write(`\n${fails} failed, ${warns} warnings, ${results.length - fails - warns} ok\n`);
  process.exit(fails ? 1 : 0);
}
