# Check and fix

`T check <name>` measures the rendered file and lists problems with their fixes: text outside the safe area, hidden or overlapping text, dead air, black picture, missing or late captions, loudness, and words Whisper may have skipped. It then lists frame sheets, one frame per scene, with the caption that should be showing. Add `--restart` when starting on a new edit; it resets the round count.

1. Look at **every** sheet. For each frame ask:
   - Is every word spelled correctly, in the right language and direction? Compare with the transcript around it, not only with the caption.
   - Does text cover a face, or sit too close to another item?
   - Does the title say only what the speaker says? Does the picture show it?
   - Does skin look natural?
2. Write what you found to `projects/<name>/findings.json`. `at` is seconds in the finished video. Run `T findings <name> <file>`; it refuses fixes that point at nothing.

   ```json
   [
     { "at": 7.0,  "worker": "words",    "problem": "name misspelled",       "fix": { "word": "w0018", "text": "Reda" } },
     { "at": 12.1, "worker": "graphics", "problem": "title covers the face", "fix": { "item": "graphics004", "props": { "y": 350, "size": 90 } } },
     { "at": 20.0, "worker": "broll",    "problem": "picture is unrelated",  "fix": { "item": "broll002", "remove": true } },
     { "at": 25.0, "worker": "cutter",   "problem": "sentence said twice",   "fix": { "cut": { "from": "w0060", "to": "w0066", "text": "the exact words", "reason": "repeated-take" } } },
     { "at": 30.0, "worker": "colour",   "problem": "face too dark",         "fix": { "set": { "exposure": 0.4 } } },
     { "at": 41.0, "worker": "words",    "problem": "cannot tell what is said here" }
   ]
   ```

   `graphics004` is the fourth item in the `graphics` list of plan.json. Leave `fix` out when only the user can decide. Never guess a word you cannot infer: report it.
3. `T fix <name>` sends every fix to its worker, renders and checks again. Run it in the background. Look at the new frames the same way.
4. After two rounds the command refuses. Stop there and tell the user what is left. If a check is clean and the frames look right, stop sooner.
