// Validates module docs. Usage: node check-docs.mjs <module>... | --all
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fail, findRoot, parseArgs, isMain, loadDecisions, parseOldDecisions, changedFiles } from './lib.mjs';
import { loadConfig } from './check-config.mjs';

export const ARCH_SECTIONS = ['Purpose', 'Code map', 'Processes and IPC', 'State and data flow', 'Dependencies', 'Invariants', 'Known risks'];

// Splits markdown into { heading: body } for "## " headings; HTML comments don't count as content.
function sections(md) {
  const out = {};
  let current = null;
  for (const line of md.replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/)) {
    const h = /^##\s+(.+?)\s*$/.exec(line);
    if (h) { current = h[1]; out[current] = ''; } else if (current) out[current] += `${line}\n`;
  }
  return out;
}

// File extensions of code and text files. "name.<ext>:<n>" with one of these is a line reference; anything else
// ("api.example.com:8080", "process.env.PORT:3000", "10:30") is not.
const FILE_EXT = 'tsx?|jsx?|mjs|cjs|mts|cts|json|jsonc|md|mdx|css|scss|sass|less|html?|vue|svelte|py|go|rs|java|kts?|swift|ya?ml|toml|sql|sh|ps1|bat|cmd|xml|svg|graphql|gql|env|txt|ini|cfg|conf|c|h|cc|cpp|hpp|cs|rb|php|snap|lock|prisma|proto';
const FILE_NAME = `[\\w@$~./\\\\[\\]()-]*[\\w\\])]\\.(?:${FILE_EXT})`;
const HAS_FILE = new RegExp(`${FILE_NAME}\\b`, 'i');
const N = '\\d+(?:\\s*(?:-|–|to|and|,)\\s*\\d+)*';
const LINE_REFS = [
  // file.tsx:12, file.tsx:1-20, file.tsx:1,5, file.tsx:12:4, file.tsx:L12
  { re: new RegExp(`${FILE_NAME}:L?\\d+(?:\\s*[-–,]\\s*\\d+)*(?!\\w|\\.\\d)`, 'gi') },
  // GitHub anchors: #L12, #L10-L20 (in a link or a permalink too)
  { re: /#L\d+(?:-L?\d+)?\b/g },
  // "line 12", "lines 10-20": a range, "at/on/in/see/near line 12", "(line 12)", "line 12 of", or any "line 12" on a line
  // that names a file. "address line 1" or "invoice lines" in plain prose is not a code reference.
  { re: new RegExp(`\\blines?\\s+\\d+\\s*(?:-|–|to)\\s*\\d+|\\b(?:at|on|in|see|near|from)\\s+lines?\\s+${N}|\\(\\s*lines?\\s+${N}|\\blines?\\s+${N}\\s+(?:of|in)\\b`, 'gi') },
  { re: new RegExp(`\\blines?\\s+${N}`, 'gi'), when: (line) => HAS_FILE.test(line) },
];

// Line references in an ARCHITECTURE.md: [{ line, ref }]. HTML comments don't count; in a URL only a #L anchor does
// (a port is not a line); a time like 10:30 has no file name and never matches.
export function lineRefs(md) {
  const out = [];
  const lines = md.replace(/\r\n/g, '\n').replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, ' ')).split('\n');
  lines.forEach((raw, i) => {
    const line = raw.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, (u) => { const a = u.search(/#L\d/); return a < 0 ? ' '.repeat(u.length) : ' '.repeat(a) + u.slice(a); });
    const seen = [];
    for (const { re, when } of LINE_REFS) {
      if (when && !when(line)) continue;
      for (const m of line.matchAll(re)) {
        const [s, e] = [m.index, m.index + m[0].length];
        if (seen.some(([a, b]) => s < b && e > a)) continue; // one finding per spot
        seen.push([s, e]);
        out.push({ line: i + 1, ref: m[0].replace(/^\(\s*/, '').trim() });
      }
    }
  });
  return out;
}

// ARCHITECTURE.md points at code by file and name, never by line number: line numbers move with every change, so
// every pull request would rewrite them and parallel pull requests would conflict on them.
export function checkArchitecture(md) {
  const errors = [];
  const found = sections(md);
  const lower = Object.fromEntries(Object.entries(found).map(([k, v]) => [k.toLowerCase(), v]));
  for (const s of ARCH_SECTIONS) {
    const body = lower[s.toLowerCase()];
    if (body === undefined) errors.push(`ARCHITECTURE.md: missing section "## ${s}"`);
    else if (!body.trim()) errors.push(`ARCHITECTURE.md: section "## ${s}" is empty (write it, or the literal text "None.")`);
  }
  for (const { line, ref } of lineRefs(md)) {
    errors.push(`ARCHITECTURE.md: "${ref}" (at line ${line} of the file) is a line reference; use a name instead: the file plus the function, component, hook, class, method, constant, type, IPC channel, route, key or prop it means (line numbers move with every change)`);
  }
  return errors;
}

// The frozen DECISIONS.md on its own (format only). The decisions of a module as a whole: loadDecisions in lib.mjs.
export const checkDecisions = (md) => parseOldDecisions(md).errors.map((e) => `DECISIONS.md: ${e}`);

// ARCHITECTURE.md is required. DECISIONS.md (frozen, the older decisions) and decisions/<run-id>.md (one per run) are
// both optional: a module with neither has no decisions yet.
export function checkModuleDocs(root, docsPath) {
  const dir = join(root, docsPath);
  if (!existsSync(dir)) return [`${docsPath}/ does not exist`];
  const errors = [];
  const arch = join(dir, 'ARCHITECTURE.md');
  if (!existsSync(arch)) errors.push(`${docsPath}/ARCHITECTURE.md does not exist`);
  else errors.push(...checkArchitecture(readFileSync(arch, 'utf8')).map((e) => `${docsPath}/${e}`));
  errors.push(...loadDecisions(dir).errors.map((e) => `${docsPath}/${e}`));
  return errors;
}

// Uncommitted changes (against HEAD, untracked files included) to decision files this run must not write: the frozen
// DECISIONS.md, and any other run's decisions/<id>.md. The docs updater's own writes are uncommitted; files a merge or an
// earlier commit brought onto the branch are not, so they never count here.
// changed: the list from changedFiles(root, 'HEAD'), to share one git call across modules; computed when left out.
export function forbiddenDecisionChanges(root, docsPath, runId, changed = null) {
  const d = docsPath.replace(/\\/g, '/').replace(/\/+$/, '');
  // bothSides: a git mv of DECISIONS.md must show the frozen file it moved away, not only the new name.
  if (!changed) { try { changed = changedFiles(root, 'HEAD', { bothSides: true }); } catch { return []; } }
  // checkout HEAD restores the index too, so it also undoes a staged edit, delete or git mv.
  const undo = (f) => `git checkout HEAD -- ${f}, or delete the file if this run created it`;
  // Case-insensitive, as in the guard (decisionFileReason): on Windows and macOS the case on disk can differ from the config.
  const frozen = `${d}/DECISIONS.md`.toLowerCase();
  const own = `${d}/decisions/${runId}.md`.toLowerCase();
  const out = [];
  for (const f of changed) {
    const p = f.toLowerCase();
    if (p === frozen) out.push(`${f} is frozen: nothing writes to it, not even a Status change, a move or a delete. Undo it: ${undo(f)}. Record the decision in ${d}/decisions/${runId}.md; to replace an old decision, the new entry says "- Supersedes: <id>"`);
    else if (p.startsWith(`${d}/decisions/`.toLowerCase()) && p !== own) out.push(`${f} is another run's module decisions file (uncommitted): this run writes only ${d}/decisions/${runId}.md. If this run changed it, undo it: ${undo(f)}; if it is left over from an earlier run, commit it first`);
  }
  return out;
}

if (isMain(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const root = findRoot();
  const { config, errors } = loadConfig(root);
  if (errors.length) fail(`check-docs: eh.config.json is invalid (${errors[0]})`);
  const names = args.all ? Object.keys(config.modules) : args._;
  if (!names.length) fail('usage: check-docs.mjs <module>... | --all');
  let bad = 0;
  for (const name of names) {
    const mod = config.modules[name];
    if (!mod) { process.stderr.write(`${name}: not a module in eh.config.json\n`); bad++; continue; }
    const errs = checkModuleDocs(root, mod.docs);
    if (errs.length) { bad++; process.stdout.write(`✘ ${name}\n${errs.map((e) => `    - ${e}`).join('\n')}\n`); } else process.stdout.write(`✔ ${name}\n`);
  }
  process.exit(bad ? 1 : 0);
}
