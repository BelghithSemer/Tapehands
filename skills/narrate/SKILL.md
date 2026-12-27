---
name: narrate
description: Make a vertical reel with no person in it, from screenshots, images or clips and a computer voice. Use when the user has pictures and a subject but no filmed speaker.
argument-hint: <what the reel is about, and where the pictures are>
disable-model-invocation: true
---

Make this reel: $ARGUMENTS

Run every command from the user's project folder. `T` below stands for `node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts"`.

1. Look at every picture the user gave, and at frames along every clip. Put copies in `assets/<name>/`. Note what each one shows and at which second. Do not show names, phone numbers or e-mail addresses of real people: crop them or use another moment.

2. Write the script, in the user's language, to `projects/<name>/script.json`:
   ```json
   { "language": "fr", "voice": "kokoro:ff_siwis", "speed": 1,
     "lines": [{ "text": "Plus de 20 formations.", "say": "Plus de vingt formations.", "pause": 0.3 }] }
   ```
   - Every fact must come from the user's own words or files. Never add a number, a promise or a claim.
   - 60 to 90 words make about 30 seconds. One idea per line. The first line is a question or a problem the viewer knows. The last says what to do.
   - `text` is what captions show. `say` is only for names and numbers the voice gets wrong.
   - Voices: `kokoro:ff_siwis` (French), `kokoro:af_heart` (English). There is no Arabic voice; ask for a recording and use `/tapehands:edit` instead. If the voice is not installed, tell the user it downloads about 370 MB, and run `npm run setup -- voice` in `${CLAUDE_PLUGIN_ROOT}` only if they agree. `windows:<voice name>` uses a voice already in Windows, which is only for a language that voice speaks. Never let the user judge a reel read by a voice of another language.

3. Run `T narrate <name> projects/<name>/script.json` in the background. It prints the words with ids. Changing the script or the voice later is the same command: only new lines are read, and the plan is placed again. If you added or removed words, ids after them move, so check the plan.

4. Plan the scenes with [scenes.md](../edit/scenes.md), then follow steps 5 to 8 of [the edit skill](../edit/SKILL.md): storyboard first, and stop there for the user's approval. For a reel without a speaker:
   - Set `look` from the user's own colours, with `captions: "top"`, so captions never cover a screenshot.
   - Do not write a title that only repeats the caption. Cut the part that matters out of a wide clip or a screenshot, so it can be read on a phone. Do not show the same picture in two scenes in a row.
   - Change something on screen every 2 to 3 seconds, and the `ground` with every new idea.
   - Put app screenshots in a `phone` and web pages in a `window`. Crop the status bar away first. Point at what is being said with `mark` or `focus`.
   - If the script counts steps, show `steps`.

5. After the first render, look at frames through every change of page, not only at settled scenes.

6. Tell the user which voice was used, and that they should listen to the names.
