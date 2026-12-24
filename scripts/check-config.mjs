// Validates eh.config.json. Usage: node check-config.mjs [path-to-config]
import { existsSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { CONFIG_FILE, findRoot, readJson, isMain, pluginVersion, atLeast, UPDATE_COMMAND } from './lib.mjs';

const TOP_KEYS = ['version', 'ticket_pattern', 'processes', 'modules', 'tests', 'commands', 'limits', 'worktree_dir', 'secrets', 'grill_checklist', 'models', 'pr_provider', 'min_harness_version', 'gate'];
const REQUIRED_COMMANDS = ['install', 'unit_files', 'unit_related'];
// typecheck is only required when the repo is TypeScript (has tsconfig.json). The gate
// treats a missing key as "skip typecheck" for pure-JS repos.
const TS_REQUIRED_COMMANDS = ['typecheck'];
const PR_PROVIDERS = ['github', 'gitlab', 'none'];
// lint / lint_files are left out in a repo without ESLint; every lint step then skips.
const OPTIONAL_COMMANDS = ['postinstall', 'lint', 'lint_files', 'unit', 'build']; // build: still accepted so old configs stay valid, never run (C-40)
const FILES_COMMANDS = ['lint_files', 'unit_files', 'unit_related'];
const LIMITS = ['design_review_rounds', 'implement_rounds', 'attempts_per_round'];
// The optional gate block: gate.command hands lint, typecheck and tests to the repo's own gate scripts (gate.mjs).
// A string replaces all three with one command; an object replaces only the checks it names.
export const GATE_CHECKS = ['lint', 'typecheck', 'unit'];
const GATE_KEYS = ['command'];
const SEMVER = /^\d+\.\d+\.\d+$/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStrArr = (v, allowEmpty = false) => Array.isArray(v) && (allowEmpty || v.length > 0) && v.every((s) => typeof s === 'string' && s.length > 0);

// Errors stop every script; warnings don't. An unknown key is a warning, so a config written for a newer harness
// still works on an older one (min_harness_version is how a config insists on a newer one). A wrong value on a
// known key stays an error.
export function checkConfig(c) {
  const e = [];
  const w = [];
  if (!isObj(c)) return { errors: ['config: must be a JSON object'], warnings: [] };
  const unknown = (at, allowed) => w.push(`${at}: unknown key, ignored (allowed: ${allowed.join(', ')})`);

  for (const k of Object.keys(c)) if (!TOP_KEYS.includes(k)) unknown(k, TOP_KEYS);
  if (c.version !== 1) e.push('version: must be 1');

  if (c.ticket_pattern !== undefined) {
    if (typeof c.ticket_pattern !== 'string') e.push('ticket_pattern: must be a string');
    else try { new RegExp(c.ticket_pattern); } catch (err) { e.push(`ticket_pattern: invalid regular expression (${err.message})`); }
  }

  if (!isObj(c.processes)) e.push('processes: required object with main, preload, renderer glob lists');
  else {
    for (const p of ['main', 'preload', 'renderer']) if (!(p in c.processes)) e.push(`processes.${p}: required`);
    for (const [p, globs] of Object.entries(c.processes)) if (!isStrArr(globs)) e.push(`processes.${p}: must be a non-empty list of globs`);
  }

  if (!isObj(c.modules) || Object.keys(c.modules).length === 0) e.push('modules: required object with at least one module');
  else for (const [name, m] of Object.entries(c.modules)) {
    const at = `modules.${name}`;
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) e.push(`${at}: module names use lowercase letters, digits and dashes`);
    if (!isObj(m)) { e.push(`${at}: must be an object with paths and docs`); continue; }
    for (const k of Object.keys(m)) if (!['paths', 'docs'].includes(k)) unknown(`${at}.${k}`, ['paths', 'docs']);
    if (!isStrArr(m.paths)) e.push(`${at}.paths: must be a non-empty list of globs`);
    if (typeof m.docs !== 'string' || !m.docs) e.push(`${at}.docs: required folder path, e.g. "docs/${name}"`);
    else if (isAbsolute(m.docs) || m.docs.split(/[\\/]/).includes('..')) e.push(`${at}.docs: must be a path inside the repo`);
  }

  if (!isObj(c.tests)) e.push('tests: required object with unit globs');
  else {
    for (const k of Object.keys(c.tests)) if (!['unit', 'support'].includes(k)) unknown(`tests.${k}`, ['unit', 'support']);
    if (!isStrArr(c.tests.unit)) e.push('tests.unit: must be a non-empty list of globs for test files');
    if (c.tests.support !== undefined && !isStrArr(c.tests.support, true)) e.push('tests.support: must be a list of globs (mocks, fixtures, test configs, snapshots)');
  }

  if (!isObj(c.commands)) e.push(`commands: required object with ${REQUIRED_COMMANDS.join(', ')}`);
  else {
    const allAllowed = [...REQUIRED_COMMANDS, ...TS_REQUIRED_COMMANDS, ...OPTIONAL_COMMANDS];
    for (const k of REQUIRED_COMMANDS) if (typeof c.commands[k] !== 'string' || !c.commands[k].trim()) e.push(`commands.${k}: required non-empty string`);
    for (const k of Object.keys(c.commands)) {
      if (!allAllowed.includes(k)) unknown(`commands.${k}`, allAllowed);
      else if (typeof c.commands[k] !== 'string' || !c.commands[k].trim()) e.push(`commands.${k}: must be a non-empty string`);
    }
    for (const k of FILES_COMMANDS) if (typeof c.commands[k] === 'string' && !c.commands[k].includes('{files}')) e.push(`commands.${k}: must contain the {files} placeholder`);
  }

  if (!isObj(c.limits)) e.push(`limits: required object with ${LIMITS.join(', ')}`);
  else {
    for (const k of LIMITS) if (!Number.isInteger(c.limits[k]) || c.limits[k] < 1) e.push(`limits.${k}: required whole number >= 1`);
    for (const k of Object.keys(c.limits)) if (!LIMITS.includes(k)) unknown(`limits.${k}`, LIMITS);
  }

  if (c.worktree_dir !== undefined && (typeof c.worktree_dir !== 'string' || !c.worktree_dir)) e.push('worktree_dir: must be a non-empty string');
  if (!isStrArr(c.secrets, true)) e.push('secrets: required list of globs (may be empty)');
  if (isObj(c.commands) && !c.commands.lint_files !== !c.commands.lint) e.push('commands.lint and commands.lint_files: set both (repo has ESLint) or neither (repo has none)');
  if (typeof c.commands?.lint_files === 'string' && /--fix/.test(c.commands.lint_files)) e.push('commands.lint_files: must not contain --fix (the gate must never change files)');
  if (c.grill_checklist !== undefined) {
    // Legacy array form stays valid; preferred form is a path to the repo's grill checklist file.
    if (typeof c.grill_checklist === 'string') {
      if (!c.grill_checklist) e.push('grill_checklist: must be a non-empty path');
      else if (isAbsolute(c.grill_checklist) || c.grill_checklist.split(/[\\/]/).includes('..')) e.push('grill_checklist: must be a path inside the repo');
    } else if (!isStrArr(c.grill_checklist, true)) {
      e.push('grill_checklist: must be a path string or a list of strings');
    }
  }
  if (c.pr_provider !== undefined && !PR_PROVIDERS.includes(c.pr_provider)) e.push(`pr_provider: must be one of ${PR_PROVIDERS.join(', ')}`);
  if (c.models !== undefined) {
    if (!isObj(c.models)) e.push('models: must be an object of agent name to model');
    else for (const [a, m] of Object.entries(c.models)) if (typeof m !== 'string' || !m) e.push(`models.${a}: must be a non-empty string`);
  }
  if (c.min_harness_version !== undefined && (typeof c.min_harness_version !== 'string' || !SEMVER.test(c.min_harness_version))) {
    e.push('min_harness_version: must be a version like "0.2.0"');
  }
  if (c.gate !== undefined) {
    const gateCmd = (at, cmd) => {
      if (typeof cmd !== 'string' || !cmd.trim()) e.push(`${at}: must be a non-empty command`);
      else if (cmd.includes('{files}')) e.push(`${at}: runs as written, without the {files} placeholder (the repo's gate script finds the changed files itself)`);
      else if (/--fix\b/.test(cmd)) e.push(`${at}: must not contain --fix (the gate must never change files)`);
    };
    if (!isObj(c.gate)) e.push('gate: must be an object, e.g. { "command": "yarn gate" }');
    else {
      for (const k of Object.keys(c.gate)) if (!GATE_KEYS.includes(k)) unknown(`gate.${k}`, GATE_KEYS);
      const cmd = c.gate.command;
      if (typeof cmd === 'string') gateCmd('gate.command', cmd);
      else if (isObj(cmd)) {
        for (const k of Object.keys(cmd)) if (!GATE_CHECKS.includes(k)) unknown(`gate.command.${k}`, GATE_CHECKS);
        const named = GATE_CHECKS.filter((k) => k in cmd);
        if (!named.length) e.push(`gate.command: name at least one of ${GATE_CHECKS.join(', ')}`);
        for (const k of named) gateCmd(`gate.command.${k}`, cmd[k]);
      } else if (cmd !== undefined) e.push(`gate.command: must be one command ("yarn gate") or an object with commands for ${GATE_CHECKS.join(', ')}`);
    }
  }
  return { errors: e, warnings: w };
}

export const validateConfig = (c) => checkConfig(c).errors;

// The repo gate commands gate.mjs runs instead of its own checks: {} without gate.command (the harness's own lint,
// typecheck and unit checks, as before), { repo_gate: cmd } for one command, or { lint?, typecheck?, unit? }.
export function gateCommandsOf(config) {
  const cmd = config?.gate?.command;
  if (typeof cmd === 'string') return { repo_gate: cmd };
  if (isObj(cmd)) return Object.fromEntries(GATE_CHECKS.filter((k) => typeof cmd[k] === 'string').map((k) => [k, cmd[k]]));
  return {};
}
// Which of the harness's own checks a repo command replaces.
export const replacedChecks = (config) => {
  const g = gateCommandsOf(config);
  return 'repo_gate' in g ? [...GATE_CHECKS] : Object.keys(g);
};

// One line when the config asks for a newer harness than this one, else null. Runs refuse to start on it.
export function harnessVersionProblem(config, have = pluginVersion()) {
  const want = config?.min_harness_version;
  if (typeof want !== 'string' || !SEMVER.test(want)) return null;
  if (have && atLeast(have, want)) return null;
  return `eh.config.json needs harness ${want} or newer; this plugin is ${have ?? 'of unknown version'}. Update it: ${UPDATE_COMMAND}, then restart Claude Code.`;
}

export function loadConfig(root = findRoot()) {
  const path = join(root, CONFIG_FILE);
  if (!existsSync(path)) return { path, errors: [`${CONFIG_FILE} not found in ${root}. Run /eh:init first.`] };
  let config;
  try { config = readJson(path); } catch (err) { return { path, errors: [`${CONFIG_FILE}: not valid JSON (${err.message})`] }; }
  return { path, config, ...checkConfig(config) };
}

if (isMain(import.meta.url)) {
  const arg = process.argv[2];
  const { path, config, errors, warnings = [] } = arg ? (() => {
    try { const config = readJson(arg); return { path: arg, config, ...checkConfig(config) }; } catch (err) { return { path: arg, errors: [`cannot read ${arg}: ${err.message}`] }; }
  })() : loadConfig();
  if (warnings.length) process.stderr.write(`${path}: ${warnings.length} warning(s), not blocking\n${warnings.map((x) => `  - ${x}`).join('\n')}\n`);
  if (errors.length) {
    process.stderr.write(`${path}: ${errors.length} problem(s)\n${errors.map((x) => `  - ${x}`).join('\n')}\n`);
    process.exit(1);
  }
  const old = harnessVersionProblem(config);
  if (old) {
    process.stderr.write(`${old}\n`);
    process.exit(1);
  }
  process.stdout.write(`${path}: OK\n`);
}
