// Shared hook setup: read the payload, find the repo, its config and active run.
// Returns null when the harness does not apply (no eh.config.json, invalid config, or no active run).
// invalidConfig (path guard): an invalid or missing config while .eh/active names a run returns
// { root, runId, state, configError, configMissing } instead, so the guard can still decide without the config.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { findRoot, readJson, activeRunId } from '../scripts/lib.mjs';
import { loadConfig } from '../scripts/check-config.mjs';
import { loadState } from '../scripts/state.mjs';

export async function readPayload() {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  try { return JSON.parse(raw || '{}'); } catch { return {}; }
}

export function hookContext(payload, { needRun = true, invalidConfig = false } = {}) {
  const root = findRoot(payload.cwd || process.cwd(), false);
  if (!root) return null;
  const { path, config, errors } = loadConfig(root);
  if (errors.length) {
    const runId = invalidConfig ? activeRunId(root) : null;
    if (!runId) return null;
    let state = null;
    try { state = loadState(root, runId); } catch { /* the run folder is gone: decide without it */ }
    return { root, runId, state, configError: errors[0], configMissing: !existsSync(path) };
  }
  let state = null;
  try { state = loadState(root); } catch { /* no active run */ }
  if (needRun && !state) return null;
  return { root, config, state };
}

export function lockedFiles(ctx) {
  const p = join(ctx.root, '.eh', 'runs', ctx.state.id, 'locks.json');
  return existsSync(p) ? Object.keys(readJson(p).files ?? {}) : [];
}
