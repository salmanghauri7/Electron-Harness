import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync, copyFileSync, rmSync, realpathSync, statSync, utimesSync } from 'node:fs';
import { tmpdir, constants as osConstants } from 'node:os';
import { dirname, join, resolve, relative } from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const CONFIG_FILE = 'eh.config.json';
export const PLUGIN_ROOT = fileURLToPath(new URL('..', import.meta.url));
// The plugin's own version, from its manifest (what /plugin installed). null when the manifest can't be read.
export function pluginVersion(root = PLUGIN_ROOT) {
  try { return JSON.parse(readFileSync(join(root, '.claude-plugin', 'plugin.json'), 'utf8')).version ?? null; } catch { return null; }
}
// A marketplace refresh alone leaves the installed plugin where it is (third-party marketplaces don't auto-update by
// default); the plugin update fetches the new version.
export const UPDATE_COMMAND = '/plugin marketplace update electron-harness, then claude plugin update eh@electron-harness in a terminal';

// "1.2.3" -> [1, 2, 3]; [] when the text has no x.y.z.
export const ver = (s) => (/(\d+)\.(\d+)\.(\d+)/.exec(s || '') || []).slice(1).map(Number);
export const atLeast = (have, want) => {
  const [a, b] = [ver(have), ver(want)];
  if (a.length < 3) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
};

export function fail(message, code = 1) {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

// True when the module at moduleUrl is the script node was started with. Compares real paths, so a symlinked
// path (macOS /tmp, a Windows junction or subst drive, another drive-letter case) still runs the CLI block.
export function isMain(moduleUrl) {
  const arg = process.argv[1];
  if (!arg) return false;
  try {
    const a = realpathSync.native(fileURLToPath(moduleUrl));
    const b = realpathSync.native(resolve(arg));
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
}

export function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

// Nearest folder at or above start that holds `name`, or null.
function walkUp(start, name) {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, name))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

// Repo root = nearest folder holding eh.config.json, else the git top level, else cwd.
// useGit false (hooks): no git spawn, so non-EH repos pay nothing. Without a config the root is the nearest folder with
// .eh/active (a run whose config was renamed or deleted keeps its guard), else null.
export function findRoot(start = process.cwd(), useGit = true) {
  const dir = walkUp(start, CONFIG_FILE);
  if (dir) return dir;
  if (!useGit) return walkUp(start, join('.eh', 'active'));
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: start, encoding: 'utf8' }).trim();
  } catch {
    return resolve(start);
  }
}

export const ehDir = (root) => join(root, '.eh');
export const runDir = (root, id) => join(root, '.eh', 'runs', id);

export function activeRunId(root) {
  const file = join(ehDir(root), 'active');
  if (!existsSync(file)) return null;
  return readFileSync(file, 'utf8').trim() || null;
}

// Glob → RegExp. Supports **, *, ?, {a,b} (nestable), and a leading ! for exclusion lists.
function globBody(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      i++;
      if (glob[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '{') {
      // Split the group on top-level commas; no matching } means a literal {.
      const parts = [];
      let depth = 0, start = i + 1, end = -1;
      for (let k = i + 1; k < glob.length && end < 0; k++) {
        if (glob[k] === '{') depth++;
        else if (glob[k] === '}') { if (depth) depth--; else { parts.push(glob.slice(start, k)); end = k; } }
        else if (glob[k] === ',' && !depth) { parts.push(glob.slice(start, k)); start = k + 1; }
      }
      if (end < 0) { re += '\\{'; continue; }
      re += `(?:${parts.map(globBody).join('|')})`;
      i = end;
    } else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return re;
}
export const globToRegExp = (glob) => new RegExp(`^${globBody(glob)}$`);

// True when path matches any positive glob and no "!" glob. Paths use forward slashes.
export function matchesGlobs(path, globs) {
  const p = path.replace(/\\/g, '/');
  let hit = false;
  for (const g of globs) {
    if (g.startsWith('!')) { if (globToRegExp(g.slice(1)).test(p)) return false; }
    else if (globToRegExp(g).test(p)) hit = true;
  }
  return hit;
}

export function gitFiles(root) {
  const out = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  return out.split('\n').filter(Boolean);
}

export function now() {
  return new Date().toISOString();
}

// Runs a shell command; never throws. Returns { code, out, ms }.
export function runCmd(cmd, cwd, input) {
  const t = Date.now();
  const r = spawnSync(cmd, { cwd, shell: true, encoding: 'utf8', input, maxBuffer: 512 * 1024 * 1024 });
  return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}`, ms: Date.now() - t };
}

// Same result as runCmd, without blocking: lets the gate run lint, typecheck and tests at the same time.
export function runCmdAsync(cmd, cwd, input) {
  const t = Date.now();
  return new Promise((done) => {
    const child = spawn(cmd, { cwd, shell: true, windowsHide: true });
    const chunks = [];
    child.stdout.on('data', (c) => chunks.push(c));
    child.stderr.on('data', (c) => chunks.push(c));
    // Exit codes as a shell reports them: 127 when the command could not start, 128 + n when signal n ended it (an
    // out-of-memory kill is 137). Callers that only test for 0 are unaffected; the repo gate reads anything but 0
    // and 1 as "could not run".
    child.on('error', (err) => done({ code: 127, out: String(err.message), ms: Date.now() - t }));
    child.on('close', (code, signal) => {
      const out = Buffer.concat(chunks).toString('utf8');
      let c = code ?? (signal ? 128 + (osConstants.signals[signal] ?? 0) : 1);
      // cmd.exe exits 1 (not 127) when the command does not exist; its message says so (English Windows only).
      if (process.platform === 'win32' && c === 1 && /^'[^'\r\n]+' is not recognized as an internal or external command/m.test(out)) c = 127;
      done({ code: c, out, ms: Date.now() - t });
    });
    child.stdin.end(input ?? '');
  });
}

const git = (root, args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

// Files changed since base (committed, staged, unstaged) plus untracked files. Excludes .eh/.
// Paths come back as they are (core.quotePath=false): by default git quotes and escapes a non-ASCII path
// ("docs/facturaci\303\263n/..."), and the quoted text never matches a real path. bothSides: list a rename as its old
// and its new path (git diff otherwise names only the new one), for checks that care about the file that was moved away.
export function changedFiles(root, base, { bothSides = false } = {}) {
  const q = ['-c', 'core.quotePath=false'];
  const tracked = base ? git(root, [...q, 'diff', '--name-only', ...(bothSides ? ['--no-renames'] : []), base]).split('\n') : [];
  const untracked = git(root, [...q, 'ls-files', '-o', '--exclude-standard']).split('\n');
  return [...new Set([...tracked, ...untracked])].filter((f) => f && !f.startsWith('.eh/'));
}

// The lines the run added or changed, per file: Map<path, Set<line> | 'all'>, line numbers of the file as it is now
// (1-based), read from `git diff -U0 <base>` against the working tree. An untracked file is new: 'all'. A file the
// run only deleted lines from maps to an empty set, and one it only moved (rename detection is on, whatever the user's
// diff.renames) is left out: nothing in either is the run's. A deleted file is left out. Excludes .eh/. The gate's rule: an error on one of
// these lines is the run's to fix, even when it was there before; an error anywhere else is not checked.
export function changedLines(root, base) {
  const q = ['-c', 'core.quotePath=false'];
  const diffArgs = [...q, 'diff', '-U0', '-M', '--no-color', '--no-ext-diff', '--no-textconv', '--no-relative', '--src-prefix=a/', '--dst-prefix=b/'];
  const out = new Map();
  const parse = (diff) => {
    let file = null;
    let header = false; // between "diff --git" and the first hunk: only there is "+++ " a file name, not an added line
    let binary = false;
    for (const line of diff.split('\n')) {
      if (line.startsWith('diff --git ')) { header = true; file = null; continue; }
      if (header && line.startsWith('Binary files ')) { binary = true; continue; }
      if (header && line.startsWith('+++ ')) {
        // A path with a space ends in a tab; a path with a quote, backslash or control character is C-quoted.
        let p = line.slice(4).replace(/\t$/, '');
        if (p.startsWith('"')) { try { p = JSON.parse(p); } catch { /* leave it as printed */ } }
        file = p === '/dev/null' ? null : p.replace(/^b\//, '');
        if (file && !out.has(file)) out.set(file, new Set());
        continue;
      }
      if (line.startsWith('@@')) {
        header = false;
        const m = file && /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
        if (m) for (let i = 0, n = m[2] === undefined ? 1 : Number(m[2]); i < n; i++) out.get(file).add(Number(m[1]) + i);
      }
    }
    return binary;
  };
  if (base && parse(git(root, [...diffArgs, base]))) {
    // A source file git treats as binary (marked -diff or binary in .gitattributes, or sniffed) prints no hunks. Diff
    // those as text, only them: --numstat -z names them ("-\t-\t" and the path; a rename adds the old and new path).
    const fields = git(root, [...q, 'diff', '--numstat', '-z', '-M', base]).split('\0');
    const binaries = [];
    for (let i = 0; i < fields.length; i++) {
      const m = /^-\t-\t(.*)$/s.exec(fields[i]);
      if (!m) continue;
      const path = m[1] === '' ? fields[(i += 2)] : m[1]; // rename: the new path is two fields on
      if (path && /\.(?:(?:c|m)?(?:j|t)sx?|vue|svelte|json)$/i.test(path)) binaries.push(path);
    }
    for (const batch of chunkFiles(binaries)) parse(git(root, [...diffArgs, '--text', base, '--', ...batch]));
  }
  for (const f of git(root, [...q, 'ls-files', '-o', '--exclude-standard']).split('\n')) if (f) out.set(f, 'all');
  for (const f of out.keys()) if (f.startsWith('.eh/')) out.delete(f);
  return out;
}

// True when an error at file:line is on a line the run changed (see changedLines). An error without a line (rare: a
// file-level problem) counts whenever the file changed at all.
export function onChangedLine(lines, file, line) {
  const set = lines.get(file);
  if (!set) return false;
  if (set === 'all') return true;
  return line == null ? set.size > 0 : set.has(line);
}

// Git tree id of the whole working tree (tracked + untracked, minus ignored), without touching the real index:
// a copy of the index takes the changes, so only changed files are re-hashed. Lets code review diff round against round.
export function worktreeTree(root) {
  const idx = join(tmpdir(), `eh-index-${process.pid}-${Date.now()}`);
  const real = resolve(root, git(root, ['rev-parse', '--git-path', 'index']).trim());
  try {
    if (existsSync(real)) {
      copyFileSync(real, idx);
      // The copy keeps the index's own time. git trusts a file whose size and time match its entry only when
      // the index is newer than the entry; a copy with a new time is newer than every entry, so a same-size
      // edit made in the second in which git recorded the file would be invisible.
      const { atime, mtime } = statSync(real);
      utimesSync(idx, atime, mtime);
    }
    const env = { ...process.env, GIT_INDEX_FILE: idx };
    execFileSync('git', ['add', '-A'], { cwd: root, env, stdio: 'ignore' });
    return execFileSync('git', ['write-tree'], { cwd: root, env, encoding: 'utf8' }).trim();
  } finally {
    rmSync(idx, { force: true });
  }
}

// Files tracked at base (forward slashes); empty without a base.
export function filesAtBase(root, base) {
  if (!base) return [];
  try { return git(root, ['ls-tree', '-r', '-z', '--name-only', base]).split('\0').filter(Boolean); } catch { return []; }
}

// One file's change since base, counted from `git diff -U0`: lines added and removed, and removed lines
// holding an expectation (expect( or assert): the count a reader of pr.md needs to judge a rewritten test.
export function diffCounts(root, base, file) {
  const out = { added: 0, removed: 0, expectations: 0 };
  let hunk = false;
  for (const line of git(root, ['diff', '-U0', '--no-color', '--no-ext-diff', base, '--', file]).split('\n')) {
    if (line.startsWith('@@')) hunk = true;
    else if (!hunk) continue;
    else if (line.startsWith('+')) out.added++;
    else if (line.startsWith('-')) { out.removed++; if (/expect\(|assert/.test(line)) out.expectations++; }
  }
  return out;
}

// Paths that differ between two commits or trees.
export const treeDiff = (root, a, b) => git(root, ['-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', a, b]).split('\n').filter(Boolean);

export function fileAtBase(root, base, file) {
  try { return git(root, ['show', `${base}:${file}`]); } catch { return null; }
}

// Splits a file list into batches whose joined length stays under Windows' command-line limit.
export function chunkFiles(files, max = 6000) {
  const out = [];
  let cur = [];
  let len = 0;
  for (const f of files) {
    if (cur.length && len + f.length + 3 > max) { out.push(cur); cur = []; len = 0; }
    cur.push(f);
    len += f.length + 3;
  }
  if (cur.length) out.push(cur);
  return out;
}

export const quoteFiles = (files) => files.map((f) => `"${f}"`).join(' ');

// "---\nkey: value\n---" front matter → object (flat, string values; lists as "[a, b]" → array).
export function frontMatter(md) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(md);
  if (!m) return null;
  const out = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_]+):\s*(.*)$/.exec(line);
    if (!kv) continue;
    const v = kv[2].trim();
    out[kv[1]] = /^\[.*\]$/.test(v) ? v.slice(1, -1).split(',').map((s) => s.trim()).filter(Boolean) : v;
  }
  return out;
}

// Body of the "## <name>" section (case-insensitive), or null.
export function mdSection(md, name) {
  const lines = md.split(/\r?\n/);
  const start = lines.findIndex((l) => new RegExp(`^##\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i').test(l));
  if (start < 0) return null;
  const end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
  return lines.slice(start + 1, end < 0 ? undefined : end).join('\n');
}

// Paths of one run's artifacts. Module docs paths come from the config.
// A pr-fix run keeps everything in the run folder: its spec plays the design, its triage the decisions file
// (so gate, guard and the shared agents work unchanged), and nothing is bundled into docs/.
export function runPaths(root, config, state) {
  const run = runDir(root, state.id);
  const docs = state.modules?.primary ? config.modules[state.modules.primary]?.docs : null;
  const designs = state.type === 'pr-fix' ? null : docs ? join(root, docs, 'designs') : null;
  const pr = state.type === 'pr-fix'
    ? { decisions: join(run, 'triage.md'), design: join(run, 'spec.md'), reviews: null, comments: join(run, 'pr-comments.json'), replies: join(run, 'replies.md') }
    : {};
  return {
    run,
    prompt: join(run, 'prompt.md'),
    locks: join(run, 'locks.json'),
    red: join(run, 'red.md'),
    checklist: join(run, 'checklist.md'),
    pr: join(run, 'pr.md'),
    implNotes: (n) => join(run, `impl-notes-r${n}.md`),
    gate: (n) => join(run, `gate-r${n}.json`),
    designs,
    decisions: designs && join(designs, `${state.id}-decisions.md`),
    design: designs && join(designs, `${state.id}.md`),
    // Per-round reports are working files in the run folder; check-review.mjs --bundle joins them into this one file.
    reviews: designs && join(designs, `${state.id}-reviews.md`),
    designReview: (n) => join(run, `design-r${n}.md`),
    codeReview: (n) => join(run, `code-r${n}.md`),
    ...pr,
  };
}

// Review report file names in a run folder, in round order (design rounds first).
export const reviewReports = (run) => (existsSync(run) ? readdirSync(run) : [])
  .filter((f) => /^(design|code)-r\d+\.md$/.test(f))
  .sort((a, b) => (a[0] === b[0] ? a.localeCompare(b, undefined, { numeric: true }) : a.startsWith('design') ? -1 : 1));

export const rel = (root, p) => relative(root, p).replace(/\\/g, '/');

// Minimal --flag value parser: returns { _: positionals, flag: value|true }.
export function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) out[key] = true;
      else { out[key] = next; i++; }
    } else out._.push(a);
  }
  return out;
}

// ---- Module decisions (since 0.2.0) ----
// docs/<module>/DECISIONS.md holds the older decisions (D-001 and up) and is frozen: nothing writes to it again, not
// even a Status change. Each run writes its own docs/<module>/decisions/<run-id>.md with ids <run-id>/D-1,
// <run-id>/D-2, ..., so parallel branches never edit the same file or take the same number. A decision is superseded
// when any decision file of the module says "Supersedes: <its id>", or (old entries only) its own Status line says so.

// A run id, as state.mjs init accepts it.
export const RUN_ID = '[A-Za-z0-9][A-Za-z0-9._-]{0,63}';
const DECISION_ID_SRC = `(?<![\\w./-])(?:${RUN_ID}/D-\\d+|D-\\d{3,})(?![\\w/-])`;
// "D-003/D-004" and "G-01/D-002" are two ids side by side, not one new id: an item id of the harness on the left and an
// old D-NNN on the right. A ticket key like FE-123 or AC-7 is a valid run id, so "FE-123/D-1" stays one new id (run ids
// come from ticket_pattern, and new decisions count D-1, D-2, ... where old ones are D-001 and up).
const ITEM_ID = /^(?:D|G|AC|R|C|FE|BE|O|T)-\d+$/;
const twoIds = (id) => { const [left, right] = id.split('/'); return ITEM_ID.test(left) && /^D-\d{3,}$/.test(right); };
// Decision ids in a text: new <run-id>/D-n and old D-NNN (never the D-n part of a new id on its own).
export const decisionIds = (text) => ((text ?? '').match(new RegExp(DECISION_ID_SRC, 'g')) ?? [])
  .flatMap((id) => (twoIds(id) ? id.split('/').filter((p) => /^D-\d{3,}$/.test(p)) : [id]));
export const isDecisionId = (s) => (new RegExp(`^${DECISION_ID_SRC}$`).test(s ?? '') && !twoIds(s)) || /^D-\d{3,}$/.test(s ?? '');

const decisionBlocks = (md) => md.replace(/\r\n/g, '\n').replace(/<!--[\s\S]*?-->/g, '').split(/^(?=## )/m).filter((b) => b.startsWith('## '));
const decisionField = (block, name) => new RegExp(`^- ${name}:[ \\t]*(.*)$`, 'm').exec(block)?.[1].trim();

function requireDecisionWhy(block, id, errors) {
  for (const f of ['Decision', 'Why']) if (!decisionField(block, f)) errors.push(`${id}: "- ${f}:" is missing or empty`);
}

// The frozen DECISIONS.md: "## D-001 — <title>" and "- Date: ... · Ticket: ... · Status: active | superseded by <id>".
// Errors carry no file name; loadDecisions adds it.
export function parseOldDecisions(md) {
  const entries = [];
  const errors = [];
  const nums = [];
  for (const block of decisionBlocks(md)) {
    const head = /^## (D-(\d{3,})) — (.+)$/m.exec(block);
    if (!head) { errors.push(`heading "${block.split('\n')[0]}" must look like "## D-001 — <title>"`); continue; }
    const [, id, num, title] = head;
    nums.push(Number(num));
    const meta = /^- Date: (\d{4}-\d{2}-\d{2}) · Ticket: (.+?) · Status: (.+)$/m.exec(block);
    let status = 'active';
    if (!meta) errors.push(`${id}: needs a line "- Date: YYYY-MM-DD · Ticket: <id or none> · Status: active"`);
    else if (!new RegExp(`^(active|superseded by (?:${DECISION_ID_SRC})(?:, (?:${DECISION_ID_SRC}))*)$`).test(meta[3].trim())) errors.push(`${id}: Status must be "active" or "superseded by D-NNN"`);
    else status = meta[3].trim();
    requireDecisionWhy(block, id, errors);
    entries.push({ id, title: title.trim(), ticket: meta?.[2].trim() ?? null, date: meta?.[1] ?? null, ownStatus: status, supersedes: [], file: 'DECISIONS.md', run: null });
  }
  for (let i = 1; i < nums.length; i++) if (nums[i] <= nums[i - 1]) errors.push(`D-${String(nums[i]).padStart(3, '0')} is out of order or duplicated (numbers must increase; DECISIONS.md is frozen, so fix it outside a run, in its own commit)`);
  return { entries, errors };
}

// One run's decisions/<run-id>.md: "## <run-id>/D-1 — <title>", "- Date: YYYY-MM-DD · Ticket: <id or none>",
// optional "- Supersedes: <id>, <id>", "- Decision:", "- Why:", "- Design:". No Status line: status is computed.
export function parseRunDecisions(md, run) {
  const entries = [];
  const errors = [];
  if (!new RegExp(`^${RUN_ID}$`).test(run)) errors.push(`"${run}.md" is not named after a run id (letters, digits, dot, dash, underscore)`);
  for (const block of decisionBlocks(md)) {
    const head = new RegExp(`^## (${RUN_ID})/D-(\\d+) — (.+)$`, 'm').exec(block);
    if (!head) { errors.push(`heading "${block.split('\n')[0]}" must look like "## ${run}/D-1 — <title>"`); continue; }
    const [, idRun, num, title] = head;
    const id = `${idRun}/D-${num}`;
    if (idRun !== run) errors.push(`${id}: the run id in a decision id must be the file name (${run}/D-${num} in decisions/${run}.md)`);
    if (/^- Status:/m.test(block) || /^- Date:.*· Status:/m.test(block)) errors.push(`${id}: no Status line in decisions/; the status is computed (a later decision says "- Supersedes: ${id}")`);
    const meta = /^- Date: (\d{4}-\d{2}-\d{2}) · Ticket: (.+?)[ \t]*$/m.exec(block);
    if (!meta || /· Status:/.test(meta[2])) errors.push(`${id}: needs a line "- Date: YYYY-MM-DD · Ticket: <id or none>"`);
    // Optional; "none" or "-" means none. Ids may be in backticks.
    const sup = decisionField(block, 'Supersedes')?.replace(/`/g, '');
    const noneSup = sup === undefined || /^(none|-|—)?$/i.test(sup);
    const supersedes = noneSup ? [] : decisionIds(sup);
    if (!noneSup && (!supersedes.length || sup.replace(new RegExp(DECISION_ID_SRC, 'g'), '').replace(/[\s,;]|\band\b/g, ''))) errors.push(`${id}: "- Supersedes:" lists decision ids separated by commas (D-003, <run-id>/D-2), or leave the line out`);
    requireDecisionWhy(block, id, errors);
    entries.push({ id, title: title.trim(), ticket: meta?.[2].trim() ?? null, date: meta?.[1] ?? null, ownStatus: 'active', supersedes, file: `decisions/${run}.md`, run, design: decisionField(block, 'Design') ?? null });
  }
  return { entries, errors };
}

// Every decision of one module: DECISIONS.md (when present) plus each decisions/*.md, in that order.
// Returns { entries: [{ id, title, ticket, status, supersedes, supersededBy, file, ... }], errors } where status is
// "active" or "superseded by <id>[, <id>]" and file is relative to the module's docs folder. A module with neither
// file has no decisions and no errors.
export function loadDecisions(docsDir) {
  const entries = [];
  const errors = [];
  const old = join(docsDir, 'DECISIONS.md');
  if (existsSync(old)) {
    const r = parseOldDecisions(readFileSync(old, 'utf8'));
    entries.push(...r.entries);
    errors.push(...r.errors.map((e) => `DECISIONS.md: ${e}`));
  }
  const dir = join(docsDir, 'decisions');
  const files = existsSync(dir) && statSync(dir).isDirectory() ? readdirSync(dir).filter((f) => f.endsWith('.md')).sort() : [];
  for (const f of files) {
    const r = parseRunDecisions(readFileSync(join(dir, f), 'utf8'), f.slice(0, -3));
    entries.push(...r.entries);
    errors.push(...r.errors.map((e) => `decisions/${f}: ${e}`));
  }
  const byId = new Map();
  for (const e of entries) {
    if (byId.has(e.id)) errors.push(`${e.file}: ${e.id} is a duplicate id (also in ${byId.get(e.id).file})`);
    else byId.set(e.id, e);
  }
  const supersededBy = new Map();
  for (const e of entries) {
    for (const s of e.supersedes) {
      if (s === e.id) errors.push(`${e.file}: ${e.id} supersedes itself`);
      else if (!byId.has(s)) errors.push(`${e.file}: ${e.id} supersedes ${s}, which is not a decision of this module (DECISIONS.md or decisions/)`);
      else supersededBy.set(s, [...(supersededBy.get(s) ?? []), e.id]);
    }
  }
  return {
    entries: entries.map(({ ownStatus, ...e }) => ({
      ...e,
      supersededBy: supersededBy.get(e.id) ?? [],
      status: supersededBy.has(e.id) ? `superseded by ${supersededBy.get(e.id).join(', ')}` : ownStatus,
    })),
    errors,
  };
}
