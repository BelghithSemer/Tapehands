---
name: edit
description: Turn a raw talking-head video into an edited 1080x1920 reel with cuts, clean voice, colour, B-roll, graphics, music and captions. Also accepts a voice recording with no picture. Use when the user asks to edit a clip with Tapehands.
argument-hint: <video> [--language ar|fr|en]
disable-model-invocation: true
---

Edit this video: $ARGUMENTS

Run every command from the user's project folder. `T` below stands for `node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts"`. Never modify the source video. Never edit timeline.json by hand; the commands validate it.

1. Run `T edit <video> --stop-for-takes` (add `--language` if the user named one). It is slow on a CPU, roughly 2 to 3 minutes per minute of video, so run it in the background. It transcribes, cleans the voice, cuts silence, and prints the transcript with word ids. If a tool is missing, run `npm run setup` in `${CLAUDE_PLUGIN_ROOT}` after telling the user what it downloads.

2. Choose the takes. Read the whole transcript, then list what to remove:
   - False starts: a sentence abandoned and begun again.
   - Repeated takes: the same line said twice or more. Keep the most complete and fluent one, which is usually the last.
   - Stray fillers ("um", "euh", "يعني" used as filler) only when they stand alone.
   Keep deliberate repetition, lists and emphasis. When unsure, keep it. What is left must still read as whole sentences.

   If the user asked for a length, also remove whole passages until about that much speech is left (`reason` `other`). Keep one line of thought: a first sentence that makes people stay, the main point, one or two proofs, and what to do next. Every sentence you keep must be complete, and must not depend on one you removed. Never join pieces so that they say something the speaker did not mean. Show the user the text that is left, and wait for their agreement before planning scenes.

   Write the list to `projects/<name>/takes.json`, `[]` if there is nothing to remove:
   ```json
   [{ "from": "w0009", "to": "w0014", "text": "The secret is to cut the...", "reason": "false-start", "note": "why" }]
   ```
   `text` is the exact words from `from` to `to`, joined by single spaces, without the "(?)" marks. `reason` is `false-start`, `repeated-take`, `filler` or `other`. Then run `T takes <name> projects/<name>/takes.json`. A "skipped" message means the text did not match: fix it and run again.

3. Look for transcription mistakes, especially words marked "(?)", names and numbers. Correct only clear errors: `T fix-word <name> <id> <text>`. If "check phrase" warnings appeared, tell the user which seconds to listen to.

4. Plan the scenes. Skip this if the user wants captions only: run `T template <name> plain` instead.
   - Run `T refresh <name>`, then `T assets` to list what is in `assets/`. Look at any picture, and a frame of any clip, before using it. Look at a frame of the source to see where the face is.
   - Read [scenes.md](scenes.md) and write `projects/<name>/plan.json`. Then run `T plan <name> projects/<name>/plan.json` and fix whatever it refuses.
   - Change the picture every 3 to 5 seconds, on a word that matters. Stay on the speaker for the first line and for personal moments.
   - Landscape source: the face fills the screen when cropped to `full`. Prefer `card` for talking and `corner` for titles; both keep the full width.
   - Green screen: if `tracks.colour.params.green` in timeline.json is 0.5 or more, never show the green cloth. Use the `cutout` layout with a `ground` from the first word to the last, changing the `ground` with each new idea.
   - Use a file only if it shows what is being said. With nothing suitable, use titles, counters and speaker layouts; never a vaguely related picture, and never download one without asking.
   - On-screen text: at most five words, taken from the speech. Never add a fact, number or claim the speaker did not say.
   - Music only from `assets/`, and only files named in a `SOURCES.md` that states their licence. The command refuses others. Never write that note yourself unless the user tells you the licence.

5. Agree on the storyboard before rendering. Skip this if the user said not to wait, or wants captions only.
   - Run `T refresh <name>`, then `T storyboard <name>`. It makes a still of every scene. Look at each one and fix what is wrong first: covered text or faces, an empty half, a picture that does not fit. Run it again after each fix; only changed scenes are made again.
   - Tell the user the storyboard is ready in the studio, under **Storyboard** (`/tapehands:studio <name>` if it is not open). **Then stop and wait.** They can also answer in the chat.
   - When they reply, run `T storyboard <name>` again: it lists each answer and note. Make the changes in plan.json, run `T plan`, and show the storyboard again. Approved scenes stay approved while they look the same. When they approve in the chat, run `T approve <name>`.

6. Run `T refresh <name>`, then `T render <name>` in the background. It ends with PASS or FAIL for each measured check. After the first time, only what changed is drawn again.

7. Check it, following [checking.md](checking.md): `T check <name> --restart`, look at every frame it lists, add what you see, then `T fix <name>`. Two fix rounds at most.

8. Tell the user where the file is, which assets you used, what you removed and why, what the checker fixed, what is still wrong, and anything that needs their ear.

If the user gives more clips as other openings for the same reel, follow [hooks.md](hooks.md) after step 8.
