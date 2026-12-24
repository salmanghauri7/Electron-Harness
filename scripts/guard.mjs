// Path guard decisions (used by hooks/path-guard.mjs). Pure given root/config/state/locks.
// Writes: per-phase allowlist for the main session and unknown subagents; per-agent allowlists for eh agents.
// Reads: eh agents and EGM reviewers may not read the files their phase must not see.
// Shell: subagents may not run the harness commands that change the run; nobody changes locked tests or the run's
// control files through the shell; subagents may not read their hidden files through it.
// Control files (state, locks, baseline, gate results) are written only by the harness scripts, through no tool at all;
// the plugin's own files are changed by nobody during a run.
import { homedir } from 'node:os';
import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { matchesGlobs, runPaths, rel, UPDATE_COMMAND } from './lib.mjs';

// The harness's own files: nobody changes them during a run.
export const PLUGIN_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

const WRITE_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
const READ_TOOLS = ['Read', 'Grep'];
const SHELL_TOOLS = ['Bash', 'PowerShell'];

function moduleDocs(config, state) {
  const mods = [state.modules?.primary, ...(state.modules?.others ?? []), ...(state.modules?.new ?? [])].filter(Boolean);
  const all = mods.length ? mods : Object.keys(config.modules);
  return all.map((m) => config.modules[m]?.docs).filter(Boolean).map((d) => `${d}/**`);
}

function moduleSource(config, state) {
  return [state.modules?.primary, ...(state.modules?.others ?? []), ...(state.modules?.new ?? [])].filter(Boolean)
    .flatMap((m) => config.modules[m]?.paths ?? []);
}

export function targets(root, config, state) {
  const p = runPaths(root, config, state);
  const r = (x) => (x ? rel(root, x) : null);
  return {
    run: `.eh/runs/${state.id}/**`,
    decisions: r(p.decisions),
    design: r(p.design),
    reviews: r(p.reviews),
    designReviews: `.eh/runs/${state.id}/design-r*`,
    codeReviews: `.eh/runs/${state.id}/code-r*`,
    prompt: r(p.prompt),
    comments: r(p.comments), // pr-fix: the raw PR comments, hidden like the prompt (the spec quotes the ones to fix)
    red: r(p.red),
    implNotes: `.eh/runs/${state.id}/impl-notes-*`,
    docs: moduleDocs(config, state),
    source: moduleSource(config, state),
    tests: [...config.tests.unit, ...(config.tests.support ?? [])],
  };
}

export function mainAllow(t, phase) {
  const x = {
    DOCS_CHECK: [t.run, ...t.docs, 'eh.config.json'],
    SETUP: [t.run],
    GRILL: [t.run, t.decisions],
    DRAFT: [t.run, t.decisions, t.design],
    DESIGN_REVIEW: [t.run],
    RESOLVE: [t.run, t.decisions, t.design],
    APPROVAL: [t.run, t.decisions, t.design],
    TESTS_FIRST: [t.run],
    IMPLEMENT: [t.run],
    GATE: [t.run],
    CODE_REVIEW: [t.run],
    DOCS_UPDATE: [t.run, ...t.docs],
    FINISH: [t.run, t.decisions, t.design, ...t.docs],
  }[phase] ?? [t.run];
  return x.filter(Boolean);
}

// Graph first: code is searched through codebase-memory (search_graph, trace_path, search_code), never grep.
const CODE_FILE = /\.(c|m)?(j|t)sx?$|\.(vue|svelte)$/;
const CODE_TYPES = new Set(['js', 'ts', 'jsx', 'tsx', 'javascript', 'typescript', 'vue', 'svelte']);
const CODE_SAMPLES = ['a.ts', 'a.tsx', 'a.js', 'a.jsx', 'a.mjs', 'a.cjs', 'a.vue', 'a.svelte'];
// ponytail: shell search detection covers the usual forms (grep/rg/findstr/Select-String, xargs, -exec), not every possible bypass (B-38).
const SHELL_SEARCH = /(?:^|[;\n(`]|&&|\|\||\$\()\s*(?:grep|egrep|fgrep|rg|ag|ack|findstr|select-string|sls|git\s+grep)\b|(?:\bxargs|-exec)\b[^|;&\n]*\b(?:grep|rg)\b|\b(?:gci|ls|dir|get-childitem)\b[^|\n]*\|\s*(?:select-string|sls)\b/i;
const GRAPH_HINT = 'Search code through the code graph: search_graph (symbols), trace_path (callers/callees), get_code_snippet (source), search_code (text or regex in code, with file_pattern/path_filter). The Grep tool is only for non-code text: give it a non-code file or folder, or a glob/type for non-code files (for example glob "*.json"). If index_status says the repo is not indexed, index it first.';

export function grepsCode(config, relPath, input) {
  if (input.type) return CODE_TYPES.has(input.type);
  if (input.glob) {
    if (input.glob.startsWith('!')) return true;
    const last = input.glob.split('/').pop();
    return CODE_SAMPLES.some((f) => matchesGlobs(f, [last]));
  }
  if (CODE_FILE.test(relPath)) return true;
  if (/[^/]\.[^/]+$/.test(relPath)) return false; // a single non-code file
  const roots = [...Object.values(config.processes ?? {}).flat(), ...Object.values(config.modules ?? {}).flatMap((m) => m.paths ?? []), ...(config.tests?.unit ?? [])]
    .map((g) => g.split(/[*?{[]/)[0]);
  return relPath === '' || roots.some((p) => p.startsWith(`${relPath}/`) || `${relPath}/`.startsWith(p));
}

const IMPLEMENTER_DENY =(t) => ['docs/**', 'eh.config.json', 'AGENTS.md', 'CLAUDE.md', '.claude/**', '.eh/**', ...t.tests];

// Files a subagent may not read: eh agents per role; any other subagent (for example one an eh agent spawned) gets the strictest set.
function readDeny(t, agent, isEh) {
  return ((isEh ? {
    'eh-test-writer': [t.decisions, t.designReviews, t.codeReviews, t.reviews, t.prompt, t.comments],
    'eh-implementer': [t.decisions, t.designReviews, t.reviews, t.prompt, t.comments],
    'eh-code-reviewer': [t.decisions, t.implNotes, t.prompt, t.comments],
    'eh-design-lens': [t.decisions, t.prompt, t.comments],
    'eh-docs-updater': [],
    'eh-impl-readiness': [t.decisions, t.prompt, t.comments],
    'eh-codebase-details': [t.decisions, t.prompt, t.comments],
  }[agent] : undefined) ?? [t.decisions, t.prompt, t.comments, t.implNotes, t.designReviews, t.reviews]).filter(Boolean);
}

// ponytail: shell detection covers the usual forms (a named path with redirection, tee, sed -i, mv, rm, git checkout, Set-Content, ...), not every possible bypass (globs, cd then a bare name, an inline script); the gate's lock check still catches test edits.
// Harness commands that change the run or re-bless tests: only the orchestrator (main session) runs them.
const CONTROL_CMD = /\b(?:state\.mjs["']?\s+(?:init|set|transition|override)|locks\.mjs["']?\s+(?:lock|relock)|pr-fix\.mjs["']?\s+start|worktree\.mjs|baseline\.mjs|gate\.mjs)\b/i;
// Commands that write, move or delete the files they name (POSIX and PowerShell). Redirection is matched against its target instead.
const SHELL_WRITE = /(?:^|[\s;&|(])(?:tee|truncate|mv|cp|rm|del|patch|set-content|add-content|out-file|remove-item|move-item|copy-item)(?=\s)|(?:^|[\s;&|(])(?:sed|perl)\b[^|;&\n]*\s-(?:[a-z]*i|-in-place)|\bgit\s+(?:checkout|restore|apply|stash)\b|\s--(?:fix|write)\b/i;
// The run's control files: only the harness scripts write them (base-lint.json is the gate's list of allowed lint failures).
const CONTROL_FILE = /\.eh[\\/]+(?:active|runs[\\/]+[^\\/\s"'`]+[\\/]+(?:state|locks|baseline|baseline-typecheck|base-lint|gate-r\d+)\.json)(?![\w.-])/i;
const controlReason = (f) => `EH guard: ${f} is written only by the harness scripts (state.mjs, locks.mjs, baseline.mjs, gate.mjs), never by hand or through the shell.`;
// Run files another actor owns: only the owner writes them (null: only a script), through the shell and the write tools alike.
const runFile = (name) => new RegExp(`\\.eh[\\\\/]+runs[\\\\/]+[^\\\\/\\s"'\`]+[\\\\/]+${name}(?![\\w.-])`, 'i');
const OWNED = [
  { file: runFile('code-r\\d+\\.md'), owner: 'eh:eh-code-reviewer', what: "It is the code reviewer's report: only eh:eh-code-reviewer writes it (check-review.mjs checks it). If it is wrong, spawn the reviewer again" },
  { file: runFile('red\\.md'), owner: 'eh:eh-test-writer', what: "It is the test writer's red evidence: only eh:eh-test-writer writes it. If it is wrong, send the test writer back" },
  { file: runFile('checklist\\.md'), owner: null, what: 'It is written only by make-checklist.mjs. If it is wrong, run make-checklist.mjs again' },
];
const ownedReason = (actor, f, o) => `EH guard: ${actor} may not write ${f}. ${o.what}.`;

// Module decisions (since 0.2.0): DECISIONS.md is frozen, and each run writes only its own decisions/<run-id>.md. Every module
// counts, touched or not. Returns the reason, or null. ponytail: write tools only; the docs updater's stop check
// (forbiddenDecisionChanges) catches a shell write.
export function decisionFileReason(config, state, relPath, actor) {
  for (const m of Object.values(config.modules ?? {})) {
    const d = (m.docs ?? '').replace(/\\/g, '/').replace(/\/+$/, '');
    if (!d) continue;
    const own = `${d}/decisions/${state.id}.md`;
    // Case-insensitive: on Windows and macOS docs/x/decisions.md is the same file as docs/x/DECISIONS.md.
    const p = relPath.toLowerCase();
    if (p === `${d}/DECISIONS.md`.toLowerCase()) return `EH guard: ${relPath} is frozen: nobody writes to it, not even a Status change. ${actor} records new decisions in ${own} (ids ${state.id}/D-1, ${state.id}/D-2, ...); a decision that replaces an old one says "- Supersedes: <id>" there.`;
    if (p.startsWith(`${d}/decisions/`.toLowerCase()) && p !== own.toLowerCase()) return `EH guard: ${relPath} belongs to another run. This run writes only ${own}.`;
  }
  return null;
}
// A repo path (or a glob with *) as a pattern that finds it in a command line, with either slash.
const inCommand = (glob) => new RegExp(`(?<![\\w.-])${glob.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\//g, '[\\\\/]+').replace(/\*+/g, '[^\\\\/\\s"\'`]*')}(?![\\w.-])`, 'i');
// The command writes a path matching `target`: redirected into it, or named by a write command in the same segment (split on | || && ; and newlines).
const redirectsTo = (cmd, target) => new RegExp(`>{1,2}\\s*["']?[^\\s"'|;&<>]*?${target.source}`, 'i').test(cmd);
const namedByWrite = (cmd, target) => cmd.split(/\|\|?|&&|;|\n/).some((seg) => SHELL_WRITE.test(seg) && target.test(seg));
const writesTo = (cmd, target) => redirectsTo(cmd, target) || namedByWrite(cmd, target);

// The command's segments, split on | || & && ; and newlines outside quotes, so the text of a --reason stays in its segment.
// A single & ends a command too (background in a POSIX shell, a separator in cmd.exe), except in a redirection (2>&1, &>).
// With unbalanced quotes every separator splits, as in the write checks.
export function segments(cmd) {
  const out = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (quote) {
      cur += c;
      if (c === '\\' && quote === '"' && cmd[i + 1] === '"') cur += cmd[++i];
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") { quote = c; cur += c; }
    else if (c === '\n' || c === ';' || c === '|' || (c === '&' && !/[<>]/.test(cmd[i - 1] ?? '') && cmd[i + 1] !== '>')) {
      out.push(cur);
      cur = '';
      if ((c === '&' || c === '|') && cmd[i + 1] === c) i++;
    } else cur += c;
  }
  if (quote) return cmd.split(/\|\|?|&&?|;|\n/);
  out.push(cur);
  return out;
}

const CONFIG_IN_CMD = inCommand('eh.config.json');

const insideDir = (dir, abs) => { const r = relative(dir, abs); return r === '' || (!/^\.\.(?:[\\/]|$)/.test(r) && !isAbsolute(r)); };
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const pathRe = (p) => p.split(/[\\/]+/).filter(Boolean).map(escRe).join('[\\\\/]+');
// The plugin root in a command line: either slash, and from the home folder as ~, $HOME or the PowerShell/cmd forms.
function pluginForms(dir) {
  const home = homedir();
  const forms = [pathRe(dir)];
  if (home && insideDir(home, dir) && dir !== home) forms.push(`(?:~|\\$HOME|\\$env:USERPROFILE|%USERPROFILE%)[\\\\/]+${pathRe(relative(home, dir))}`);
  // Windows drive paths as Git Bash / MSYS (/c/...) and Cygwin (/cygdrive/c/...) write them.
  const drive = /^([A-Za-z]):[\\/]+(.*)$/.exec(dir);
  if (drive) forms.push(`(?:/cygdrive)?/${drive[1]}/+${pathRe(drive[2])}`);
  return forms.join('|');
}
const pluginInCommand = (dir) => new RegExp(`(?:${pluginForms(dir)})(?=[\\\\/"'\\s]|$)`, 'i');
const pluginReason = (actor, what, dir) => `EH guard: ${actor} may not change ${what}: it is part of the EH harness (${dir}), which nobody changes during a run. If the harness itself is wrong, stop and tell the user; they change it outside a run.`;

// A command inside a command: $( ), backticks, or a process substitution, <( ) or >( ).
const RUNS_INNER = /\$\(|`|[<>]\(/;
// The segment runs one of the plugin's own scripts: node (or node.exe), then a .mjs file inside the plugin root, quoted or
// not, either slash. Its arguments are text (a --reason, an override), not commands, unless it runs a command inside.
export function runsPluginScript(seg, pluginRoot = PLUGIN_ROOT) {
  if (RUNS_INNER.test(seg)) return false;
  const m = new RegExp(`^\\s*(?:&\\s*)?node(?:\\.exe)?\\s+(["']?)[\\\\/]*(?:${pluginForms(pluginRoot)})((?:[\\\\/]+[^\\s"'\\\\/]+)+\\.mjs)\\1(?=\\s|$)`, 'i').exec(seg);
  return Boolean(m) && !/[\\/]\.\.(?:[\\/]|$)/.test(m[2]);
}

// git and gh commands that commit, publish, rewrite history or change branches: the user runs them, never the harness.
// The harness's own scripts run git from Node (worktree.mjs, pr-fix.mjs), not through these tools.
const GIT_ALWAYS = new Set(['commit', 'push', 'pull', 'merge', 'rebase', 'cherry-pick', 'revert', 'reset', 'clean', 'am', 'switch', 'update-ref', 'filter-branch']);
const GH_DENY = {
  pr: ['create', 'merge', 'close', 'reopen', 'ready', 'review', 'comment', 'edit', 'checkout'],
  release: ['create', 'delete', 'edit', 'upload'],
  issue: ['create', 'close', 'comment', 'edit'],
  repo: ['delete', 'rename', 'edit', 'archive'],
};
// git, its global options (-c key=value, -C <dir>, --no-pager, ...), the verb, and the rest of the segment.
const GIT_CMD = /(?<![\w./\\-])git(?:\.exe)?((?:\s+(?:-[cC]\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)|--?[\w-]+(?:=(?:"[^"]*"|'[^']*'|[^\s;&|]+))?))*)\s+([a-z][\w-]*)([^;&|\n)]*)/gi;
const GH_CMD = /(?<![\w./\\-])gh(?:\.exe)?\s+(pr|release|issue|repo)\s+([a-z-]+)[^;&|\n)]*/gi;
// gh api and the rest of its segment (a GraphQL query may span lines).
const GH_API = /(?<![\w./\\-])gh(?:\.exe)?\s+api\b([\s\S]*)/i;
// Options of git branch / git tag that take a value: their value is not a branch or tag name.
const REF_VALUE_OPT = /^--(?:contains|no-contains|merged|no-merged|points-at|sort|format|color|column)$/;
// The arguments, without redirections (2>&1, > out.txt).
const argTokens = (args) => args.replace(/\d*>>?\s*(?:&\d+|"[^"]*"|'[^']*'|[^\s"']+)?/g, ' ').match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
// The control commands in any spelling: a control script named in a segment, with one of its changing subcommands as an
// argument of its own (quoted, or after an option: state.mjs "set" x, state.mjs --reason x transition GATE).
const CONTROL_VERBS = { 'state.mjs': ['init', 'set', 'transition', 'override'], 'locks.mjs': ['lock', 'relock'], 'pr-fix.mjs': ['start'] };
const unquote = (t) => t.replace(/^["']|["']$/g, '');
const namesScript = (t, script) => t.toLowerCase() === script || /[\\/]/.test(t.slice(-script.length - 1, -script.length)) && t.toLowerCase().endsWith(script);
export function controlCommand(cmd) {
  if (CONTROL_CMD.test(cmd)) return true;
  return cmd.split(/\|\|?|&&?|;|\n/).some((seg) => {
    const toks = argTokens(seg).map(unquote);
    return Object.entries(CONTROL_VERBS).some(([script, verbs]) => {
      const i = toks.findIndex((t) => namesScript(t, script));
      return i >= 0 && toks.slice(i + 1).some((t) => verbs.includes(t.toLowerCase()));
    });
  });
}
// git branch / git tag: listing is fine; a name (create), or a delete/move/copy/annotate option, changes refs.
function namesRef(toks, changeOpt) {
  if (toks.some((t) => changeOpt.test(t))) return true;
  if (toks.some((t) => t === '--list' || t === '-l')) return false;
  for (let i = 0; i < toks.length; i++) {
    if (REF_VALUE_OPT.test(toks[i])) i++;
    else if (!toks[i].startsWith('-')) return true;
  }
  return false;
}
function gitChange(verb, args) {
  const toks = argTokens(args);
  if (GIT_ALWAYS.has(verb)) return true;
  // git checkout <branch> switches branches; only the path form (git checkout [<commit>] -- <file>) restores files.
  if (verb === 'checkout') return !toks.includes('--');
  if (verb === 'branch') return namesRef(toks, /^-[a-zA-Z]*[dDmMcC]|^--(?:delete|move|copy|force|set-upstream-to|unset-upstream|edit-description)\b/);
  if (verb === 'tag') return namesRef(toks, /^-[a-zA-Z]*[dasfmFu]|^--(?:delete|annotate|sign|force|message|file)\b/);
  if (verb === 'worktree') return ['add', 'remove', 'move'].includes(toks[0]);
  if (verb === 'stash') return !['list', 'show'].includes(toks[0]);
  return false;
}
// gh api writes with -X/--method POST|PUT|PATCH|DELETE, with a GraphQL mutation, or (not graphql) with fields or --input,
// which make it a POST. An explicit GET keeps fields as query parameters.
function ghApiWrites(args) {
  const method = /(?:^|\s)(?:-X|--method)(?:\s*=\s*|\s+|(?=[a-z]))["']?([a-z]+)/i.exec(args)?.[1].toUpperCase();
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return true;
  if (argTokens(args).some((t) => t.replace(/^["']|["']$/g, '') === 'graphql')) return /\bmutation\b/i.test(args);
  return method !== 'GET' && /(?:^|\s)(?:-[fF]|--field|--raw-field|--input)(?=[\s=]|$)|(?:^|\s)-[fF][^\s=]/.test(args);
}
// A segment that only prints text (echo, printf, Write-Output, Write-Host) or runs one of the plugin's scripts: its words are
// text, not a command. A $(, a backtick or a process substitution runs a command inside it: not text.
const textSegment = (seg, pluginRoot) => runsPluginScript(seg, pluginRoot) || (!RUNS_INNER.test(seg) && /^\s*(?:echo|printf|write-output|write-host)(?:\s|$)/i.test(seg));
function findForbiddenGit(cmd, pluginRoot) {
  for (const seg of segments(cmd)) {
    if (textSegment(seg, pluginRoot)) continue;
    for (const m of seg.matchAll(GIT_CMD)) {
      const verb = m[2].toLowerCase();
      if (gitChange(verb, m[3])) return { text: m[0].trim(), hint: verb === 'checkout' ? ' To restore a file use "git checkout -- <file>" or "git restore <file>".' : '' };
    }
    for (const m of seg.matchAll(GH_CMD)) if (GH_DENY[m[1].toLowerCase()].includes(m[2].toLowerCase())) return { text: m[0].trim(), hint: '' };
    const api = GH_API.exec(seg);
    if (api && ghApiWrites(api[1])) return { text: api[0].trim(), hint: ' Read-only gh api calls (GET, GraphQL queries) stay allowed.' };
  }
  return null;
}
// The first git or gh command in cmd that the harness never runs, as written; null when there is none.
export const forbiddenGit = (cmd, pluginRoot = PLUGIN_ROOT) => findForbiddenGit(cmd, pluginRoot)?.text ?? null;

// The plugin-root rule holds only for a plugin outside the repo. Inside it (the harness developed with itself), every file
// would be the plugin's, the run folder included; the allowlists govern those files instead.
const pluginGuarded = (root, pluginRoot) => !insideDir(root, pluginRoot);

// Shell rules that need no config: git/gh, the plugin's files, the control files, the run files other actors own.
function shellFixedRules(cmd, payload, actor, root, pluginRoot) {
  const found = findForbiddenGit(cmd, pluginRoot);
  if (found) {
    const git = found.text.replace(/\s+/g, ' ');
    return { allow: false, reason: `EH guard: ${actor} may not run "${git.length > 80 ? `${git.slice(0, 77)}...` : git}". The harness never commits, pushes, merges, resets or changes branches. The user does that, in their own terminal.${found.hint}` };
  }
  if (pluginGuarded(root, pluginRoot)) {
    // A plugin script's own segment is exempt from the write-word test (its --reason is text); redirection is not.
    const plugin = pluginInCommand(pluginRoot);
    if (redirectsTo(cmd, plugin)) return { allow: false, reason: pluginReason(actor, 'the files it names', pluginRoot) };
    if (namedByWrite(segments(cmd).filter((seg) => !runsPluginScript(seg, pluginRoot)).join('\n'), plugin)) {
      return { allow: false, reason: `${pluginReason(actor, 'the files it names', pluginRoot)} To copy a template, read it with the Read tool and write the copy with the Write tool.` };
    }
  }
  if (writesTo(cmd, CONTROL_FILE)) return { allow: false, reason: controlReason(CONTROL_FILE.exec(cmd)[0]) };
  const owned = OWNED.find((o) => o.owner !== payload.agent_type && writesTo(cmd, o.file));
  if (owned) return { allow: false, reason: ownedReason(actor, owned.file.exec(cmd)[0], owned) };
  return null;
}

// eh.config.json is invalid or missing while a run is active, so no allowlist can be computed. Reads go through; the main
// session may repair the config (Write tools on eh.config.json, or the shell minus the rules above); everything else is denied.
// state: the run's state when it loads; a guard the user turned off stays off. missing: the file is gone (renamed or deleted).
export function decideWithoutConfig({ root, runId, error, missing = false, state = null, payload, pluginRoot = PLUGIN_ROOT }) {
  if (state && (state.guard_off || ['DONE', 'ABORTED'].includes(state.phase))) return { allow: true };
  const tool = payload.tool_name;
  const input = payload.tool_input ?? {};
  const actor = payload.agent_type ? payload.agent_type : 'main session';
  const deny = { allow: false, reason: missing
    ? `EH guard: eh.config.json is missing while run ${runId} is active, so nothing can be checked. Restore it first: git checkout -- eh.config.json (or rename it back).`
    : `EH guard: eh.config.json is invalid while run ${runId} is active (${error}), so nothing can be checked. Fix eh.config.json first; if the value is in a form this plugin version does not know yet, update the plugin (${UPDATE_COMMAND}).` };
  if (SHELL_TOOLS.includes(tool)) return payload.agent_type ? deny : shellFixedRules(input.command ?? '', payload, actor, root, pluginRoot) ?? { allow: true };
  if (!WRITE_TOOLS.includes(tool)) return { allow: true };
  const raw = input.file_path ?? input.notebook_path;
  const abs = raw ? (isAbsolute(raw) ? raw : resolve(payload.cwd ?? root, raw)) : null;
  if (!payload.agent_type && abs && relative(root, abs).replace(/\\/g, '/') === 'eh.config.json') return { allow: true };
  return deny;
}

// Returns { allow: true } or { allow: false, reason }.
export function decide({ root, config, state, lockedFiles = [], payload, pluginRoot = PLUGIN_ROOT }) {
  if (!state || state.guard_off || ['DONE', 'ABORTED'].includes(state.phase)) return { allow: true };
  const tool = payload.tool_name;
  const input = payload.tool_input ?? {};
  if (SHELL_TOOLS.includes(tool) && SHELL_SEARCH.test(input.command ?? '')) {
    return { allow: false, reason: `EH guard: no grep/rg/findstr/Select-String in the shell during a run. ${GRAPH_HINT}` };
  }
  const agent = (payload.agent_type ?? '').replace(/^eh:/, '');
  const isEh = payload.agent_type?.startsWith('eh:');
  const actor = payload.agent_type ? payload.agent_type : 'main session';
  const t = targets(root, config, state);
  const relocking = state.phase === 'TESTS_FIRST' && agent === 'eh-test-writer' && isEh;
  const lockedHint = 'If the test is wrong, stop and report "RESULT: test-dispute" with the test name and why (agents), or ask the user (main session).';

  if (SHELL_TOOLS.includes(tool)) {
    const cmd = input.command ?? '';
    if (payload.agent_type && controlCommand(cmd)) {
      return { allow: false, reason: `EH guard: ${actor} may not run harness commands that change the run (state.mjs init/set/transition/override, locks.mjs lock/relock, worktree.mjs, pr-fix.mjs start, baseline.mjs, gate.mjs). The orchestrator runs them; say what you need in your final message.` };
    }
    const fixed = shellFixedRules(cmd, payload, actor, root, pluginRoot);
    if (fixed) return fixed;
    // Without the config the guard can't compute an allowlist; renaming it is not a subagent's call.
    if (payload.agent_type && writesTo(cmd, CONFIG_IN_CMD)) {
      return { allow: false, reason: `EH guard: ${actor} may not change, move or delete eh.config.json: only the user or the main session changes it. Say what needs to change in your final message.` };
    }
    const locked = relocking ? undefined : lockedFiles.find((f) => writesTo(cmd, inCommand(f)));
    if (locked) return { allow: false, reason: `EH guard: ${locked} is a locked test file. Never change it, through the shell either. ${lockedHint}` };
    const hidden = payload.agent_type && readDeny(t, agent, isEh).find((g) => inCommand(g).test(cmd));
    if (hidden) return { allow: false, reason: `EH guard: ${actor} may not read ${hidden}, through the shell either. This agent works only from the approved design and the files its brief names; that keeps its judgment independent.` };
    return { allow: true };
  }
  // Grep without a path searches the whole repo.
  const raw = input.file_path ?? input.notebook_path ?? (tool === 'Grep' ? input.path ?? '.' : undefined);
  if (!raw) return { allow: true };
  const abs = isAbsolute(raw) ? raw : resolve(payload.cwd ?? root, raw);
  if (WRITE_TOOLS.includes(tool) && pluginGuarded(root, pluginRoot) && insideDir(pluginRoot, abs)) return { allow: false, reason: pluginReason(actor, abs, pluginRoot) };
  const relPath = relative(root, abs).replace(/\\/g, '/');
  if (relPath.startsWith('..') || isAbsolute(relPath)) return { allow: true };

  if (READ_TOOLS.includes(tool) && payload.agent_type) {
    const deny = readDeny(t, agent, isEh);
    const under = (g) => tool === 'Grep' && (relPath === '' || g.startsWith(`${relPath}/`));
    const hit = deny.find((g) => matchesGlobs(relPath, [g]) || under(g));
    if (hit) {
      const scope = under(hit) ? ` Give Grep a narrower path (for example src/): ${hit} is inside ${relPath || 'the repo root'}.` : '';
      return { allow: false, reason: `EH guard: ${actor} may not read ${hit}. This agent works only from the approved design and the files its brief names; that keeps its judgment independent.${scope}` };
    }
  }
  if (tool === 'Grep' && grepsCode(config, relPath, input)) {
    return { allow: false, reason: `EH guard: Grep over code is not allowed (${relPath || 'repo root'}${input.glob ? `, glob ${input.glob}` : ''}${input.type ? `, type ${input.type}` : ''}). ${GRAPH_HINT}` };
  }
  if (!WRITE_TOOLS.includes(tool)) return { allow: true };

  if (CONTROL_FILE.test(relPath) && relPath.startsWith('.eh/')) return { allow: false, reason: controlReason(relPath) };
  const owned = OWNED.find((o) => o.owner !== payload.agent_type && o.file.test(relPath) && relPath.startsWith('.eh/'));
  if (owned) return { allow: false, reason: ownedReason(actor, relPath, owned) };
  // Windows and macOS disks ignore case: SRC/Notes/total.test.ts is the locked src/notes/total.test.ts (the shell check is case-insensitive too).
  const caseless = process.platform === 'win32' || process.platform === 'darwin';
  if (lockedFiles.some((f) => (caseless ? f.toLowerCase() === relPath.toLowerCase() : f === relPath)) && !relocking) {
    return { allow: false, reason: `EH guard: ${relPath} is a locked test file. Never edit it. ${lockedHint}` };
  }
  const decisionReason = decisionFileReason(config, state, relPath, actor);
  if (decisionReason) return { allow: false, reason: decisionReason };

  let allowed;
  let denied = [];
  if (isEh && agent === 'eh-test-writer') allowed = [...t.tests, ...t.source, t.red];
  else if (isEh && agent === 'eh-implementer') { allowed = ['**', t.implNotes]; denied = IMPLEMENTER_DENY(t); }
  else if (isEh && agent === 'eh-code-reviewer') allowed = [t.codeReviews];
  else if (isEh && agent === 'eh-docs-updater') allowed = [...t.docs];
  else if (isEh && (agent === 'eh-impl-readiness' || agent === 'eh-codebase-details')) allowed = [t.run];
  else if (isEh) allowed = [];
  else allowed = mainAllow(t, state.phase);
  allowed = allowed.filter(Boolean);

  const implNoteOk = isEh && agent === 'eh-implementer' && matchesGlobs(relPath, [t.implNotes]);
  if (!implNoteOk && (denied.some((g) => matchesGlobs(relPath, [g])) || !matchesGlobs(relPath, allowed))) {
    const hint = isEh ? 'If the design needs this change, stop and report "RESULT: design-gap" with the section and why.' : 'If this is needed, ask the user; choosing "I\'ll fix it myself" at a cap turns the guard off until /eh:resume.';
    return { allow: false, reason: `EH guard: ${actor} may not write ${relPath} during ${state.phase}. Allowed: ${denied.length ? `anything except ${denied.join(', ')}` : allowed.join(', ') || 'nothing'}. ${hint}` };
  }
  return { allow: true };
}
