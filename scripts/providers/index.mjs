// Picks a PR provider from eh.config.json's pr_provider field.
import * as github from './github.mjs';
import * as gitlab from './gitlab.mjs';

const PROVIDERS = { github, gitlab };

export function getProvider(config) {
  const name = config?.pr_provider;
  if (!name || name === 'none') throw new Error('pr_provider is not set. Add "pr_provider": "github" (or "gitlab") to eh.config.json, or re-run /eh:init.');
  const p = PROVIDERS[name];
  if (!p) throw new Error(`pr_provider "${name}" is not known. Use one of: ${Object.keys(PROVIDERS).join(', ')}.`);
  return p;
}
