// SessionStart: if this checkout has an active run, say so in a few lines.
// After compaction the orchestrator and phase files (loaded with Read) are only a summary, so point back at them.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPayload, hookContext } from './context.mjs';
import { phaseFileOf } from '../scripts/state.mjs';

const RUN_DIR = join(fileURLToPath(new URL('..', import.meta.url)), 'skills', 'run');

const payload = await readPayload();
try {
  const ctx = hookContext(payload);
  if (ctx) {
    const s = ctx.state;
    const lines = [
      `EH: active run ${s.id}${s.ticket ? ` (${s.ticket})` : ''}: ${s.title}`,
      `Phase ${s.phase}; design rounds ${s.rounds.design_review}, implement rounds ${s.rounds.implement}.`,
      s.guard_off ? 'Path guard is OFF (user fixing by hand).' : 'Path guard is on.',
    ];
    if (payload.source === 'compact' && phaseFileOf(s)) {
      lines.push(
        'The conversation was compacted mid-run: your copy of the harness instructions is only a summary now.',
        `Before the next step, re-read ${join(RUN_DIR, 'ORCHESTRATOR.md')} and ${join(RUN_DIR, 'phases', phaseFileOf(s))}, then continue the phase from its files (state.mjs get, the run folder, ${s.type === 'pr-fix' ? 'triage.md and spec.md' : 'the decisions file'}).`,
      );
    } else lines.push('Run /eh:resume to continue, /eh:status for details.');
    process.stdout.write(lines.join('\n'));
  }
} catch { /* never block session start */ }
process.exit(0);
