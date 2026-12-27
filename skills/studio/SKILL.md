---
name: studio
description: Open the Tapehands studio, a local web page to watch the workers, correct cuts and words by hand, and replay the edit.
argument-hint: "[project]"
disable-model-invocation: true
---

Open the studio: $ARGUMENTS

From the user's project folder:

1. Run this in the background, and leave it running. Leave out the name if none was given.

   `node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" studio <name> --open`

2. Read its first line for the address. If it says the port is in use, the studio is probably open already: give the user http://127.0.0.1:4848/ and only start another with `--port 4849` if that page is not theirs.

Tell the user the address, and that Space replays the edit and F is full screen. They can also correct the edit there: cut, restore or respell words in the Words tab, and drag cuts on the Cutter row, with undo, and approve or comment on scenes in the Storyboard tab. Cuts and words are saved at once but need a new render, so offer `/tapehands:render` when they are done. Everything else goes through `/tapehands:redo`, and appears on the page as it happens. Stop the background command when the user is done.
