// PreToolUse: blocks writes outside the current phase/agent allowlist, writes to locked tests,
// and reads an agent must not see. Exit 2 = blocked (stderr goes to Claude).
import { readPayload, hookContext, lockedFiles } from './context.mjs';
import { decide, decideWithoutConfig } from '../scripts/guard.mjs';

const payload = await readPayload();
try {
  const ctx = hookContext(payload, { invalidConfig: true });
  if (ctx) {
    // An invalid config during a run must not switch the guard off.
    const d = ctx.configError
      ? decideWithoutConfig({ root: ctx.root, runId: ctx.runId, error: ctx.configError, missing: ctx.configMissing, state: ctx.state, payload })
      : decide({ ...ctx, lockedFiles: lockedFiles(ctx), payload });
    if (!d.allow) { process.stderr.write(d.reason); process.exit(2); }
  }
} catch (err) {
  // ponytail: fail open on harness bugs so a broken hook never bricks the session; the gate's lock check still catches test edits.
  process.stderr.write(`EH path guard error (allowed): ${err.message}`);
}
process.exit(0);
