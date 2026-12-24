---
name: doctor
description: Health check for the Electron Agent Harness in this repo, with a fix for every failure.
disable-model-invocation: true
---

# /eh:doctor

1. Run `node ${CLAUDE_PLUGIN_ROOT}/scripts/doctor.mjs` from the repo root and show its output as is.
2. For each failure (✘), explain in one line what is wrong and what the fix does. Warnings (!) don't block runs; say so.
3. Offer to apply fixes that only touch harness files (`.gitignore` entry, `.claude/settings.json` deny rules, `eh.config.json` values). Ask before each. Anything else (installing tools, changing ESLint config, editing source) goes through `/eh:init` or the user.
4. Never commit.
