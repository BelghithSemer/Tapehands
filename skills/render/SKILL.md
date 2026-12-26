---
name: render
description: Export the current Tapehands project to MP4.
argument-hint: "[project]"
disable-model-invocation: true
---

Export: $ARGUMENTS

From the user's project folder, using the most recently changed folder in `projects/` if none was named:

1. `node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" refresh <name>` brings stale tracks up to date.
2. `node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" render <name>` in the background. Add `--quality draft` for a quick look or `--quality high` for a master.

Report the path of `output.mp4` and any check that says FAIL.
