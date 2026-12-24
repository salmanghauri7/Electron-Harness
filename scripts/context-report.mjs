// Context used by a EH run, from a Claude Code session transcript.
// Usage: context-report.mjs <session.jsonl>
//   Transcripts: ~/.claude/projects/<project>/<session-id>.jsonl; subagents in <session-id>/subagents/.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fail, isMain } from './lib.mjs';

const PLUGIN_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const BEFORE_RUN = '(before run)';
const FIRST_PHASE = 'DOCS_CHECK';
const CHARS_PER_TOKEN = 4;
// Only a real call: `node <path>state.mjs ...` at the start of the command or after && / ;
const PHASE_CALL = /(?:^|&&|;)\s*node\s+(?:"[^"]*|'[^']*|\S*)(?:state\.mjs["']?\s+(?:(init)\b|transition\s+([A-Z_]+))|pr-fix\.mjs["']?\s+(start)\b)/;

const slash = (p) => resolve(p).replace(/\\/g, '/');
const norm = (p) => slash(p).toLowerCase();
const contextOf = (u) => u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
const textLength = (c) => (typeof c === 'string' ? c.length : (c ?? []).reduce((n, b) => n + (b.text?.length ?? 0), 0));
export const parseLines = (text) => text.split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });

// Main session: context per phase, and harness files read into it.
export function mainReport(entries, pluginRoot = PLUGIN_ROOT) {
  const root = norm(pluginRoot);
  const phases = [];
  const reads = new Map();
  const harnessFiles = {};
  let phase = { name: BEFORE_RUN, turns: 0, start: null, end: 0 };
  let first = 0, peak = 0, last = 0, pending = null;
  for (const e of entries) {
    const content = Array.isArray(e.message?.content) ? e.message.content : [];
    if (e.type === 'assistant' && e.message.usage) {
      last = contextOf(e.message.usage);
      first ||= last;
      peak = Math.max(peak, last);
      phase.start ??= last;
      phase.turns += 1;
      phase.end = last;
    }
    for (const c of content) {
      if (c.type === 'tool_use' && c.name === 'Read' && norm(c.input.file_path ?? '').startsWith(root)) reads.set(c.id, slash(c.input.file_path).slice(root.length + 1));
      if (c.type === 'tool_use' && c.name === 'Bash') {
        const m = PHASE_CALL.exec(c.input.command ?? '');
        if (m) pending = { id: c.id, name: m[1] ? FIRST_PHASE : m[3] ? 'TRIAGE' : m[2] };
      }
      if (c.type === 'tool_result' && reads.has(c.tool_use_id)) {
        const file = reads.get(c.tool_use_id);
        harnessFiles[file] = (harnessFiles[file] ?? 0) + Math.round(textLength(c.content) / CHARS_PER_TOKEN);
      }
      if (c.type === 'tool_result' && c.tool_use_id === pending?.id) {
        if (!c.is_error) {
          phases.push(phase);
          phase = { name: pending.name, turns: 0, start: last, end: last };
        }
        pending = null;
      }
    }
  }
  phases.push(phase);
  return { first, peak, last, phases: phases.filter((p) => p.turns), harnessFiles };
}

// One subagent transcript: type, peak context, output tokens.
export function agentReport(entries, meta = {}) {
  const seen = new Set();
  let peak = 0, output = 0;
  for (const e of entries) {
    const u = e.type === 'assistant' && e.message.usage;
    if (!u) continue;
    peak = Math.max(peak, contextOf(u));
    if (!seen.has(e.message.id)) { seen.add(e.message.id); output += u.output_tokens ?? 0; }
  }
  return { type: meta.agentType ?? 'unknown', description: meta.description ?? '', peak, output };
}

const k = (n) => `${(n / 1000).toFixed(1)}k`;

if (isMain(import.meta.url)) {
  const file = process.argv[2];
  if (!file || !existsSync(file)) fail('usage: context-report.mjs <session.jsonl>');
  const r = mainReport(parseLines(readFileSync(file, 'utf8')));
  const out = [
    '# Main session',
    `First turn ${k(r.first)} (Claude Code's own overhead), peak ${k(r.peak)}, last ${k(r.last)}.`,
    '',
    '| Phase | Turns | Context at end | Added in phase |',
    '|---|---|---|---|',
    ...r.phases.map((p) => `| ${p.name} | ${p.turns} | ${k(p.end)} | ${k(p.end - p.start)} |`),
    '',
    '## Harness files read into the main session (estimate, chars / 4)',
    ...Object.entries(r.harnessFiles).sort((a, b) => b[1] - a[1]).map(([f, t]) => `- ${k(t)} ${f}`),
    `- total ${k(Object.values(r.harnessFiles).reduce((a, b) => a + b, 0))}`,
  ];
  const dir = join(file.replace(/\.jsonl$/, ''), 'subagents');
  if (existsSync(dir)) {
    const agents = readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) => {
      const metaPath = join(dir, f.replace(/\.jsonl$/, '.meta.json'));
      return agentReport(parseLines(readFileSync(join(dir, f), 'utf8')), existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, 'utf8')) : {});
    });
    out.push('', `# Subagents (${agents.length}, each in its own window)`, '', '| Agent | Peak context | Output | Task |', '|---|---|---|---|',
      ...agents.map((a) => `| ${a.type} | ${k(a.peak)} | ${k(a.output)} | ${a.description.slice(0, 60)} |`));
  }
  process.stdout.write(`${out.join('\n')}\n`);
}
