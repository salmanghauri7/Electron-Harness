---
name: status
description: Show the active Electron Agent Harness run, or with --report the metrics across all runs in this checkout.
argument-hint: "[--report]"
disable-model-invocation: true
---

# /eh:status

Run `node ${CLAUDE_PLUGIN_ROOT}/scripts/status.mjs $ARGUMENTS` from the repo root and show its output as is. With `--report`, add at most three lines on what stands out (for example many rounds, repeated overrides, flaky tests). Change nothing.
