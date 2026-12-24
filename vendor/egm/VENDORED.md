# Vendored: Elephant-Goldfish Model (EGM)

- Source: https://github.com/google/elephant-goldfish-model
- Tag: v0.1.1, commit dea7761de06ce5b51c177ebb9bba0469f24af5a4
- Copied from: `distributions/claude/` (the Claude Code packaging)
- License: Apache-2.0 (see LICENSE in this folder)

## What was changed

- Not copied: `skills/egm-brainstorm/`, the plugin manifests, `agents/openai.yaml` files, icons, tests.
- Everything else in this folder is byte-for-byte upstream.
- The Claude subagent adapters (`distributions/claude/.claude-plugin/agents/*.md`) live in the harness's `agents/` folder as `eh-impl-readiness.md` and `eh-codebase-details.md`. The only edit to the adapter prompts: `${CLAUDE_PLUGIN_ROOT}/agents/` became `${CLAUDE_PLUGIN_ROOT}/vendor/egm/agents/`. In the harness they register as `eh:eh-impl-readiness` / `eh:eh-codebase-details`.

## How the harness uses it

The skills here are not registered as skills. Harness phase files read `vendor/egm/skills/<name>/SKILL.md` and follow it with harness overrides (EGM root = `${CLAUDE_PLUGIN_ROOT}/vendor/egm`, subagent names `eh:eh-impl-readiness` / `eh:eh-codebase-details`, artifact directory = the run folder).

## Updating

Re-copy from a newer tag with the same exclusions, re-apply the adapter path edit, update the tag and commit above, then run the test suite.
