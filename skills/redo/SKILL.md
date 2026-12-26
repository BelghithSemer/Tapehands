---
name: redo
description: Re-run one Tapehands worker with an instruction, such as "redo captions bigger" or "redo cutter keep the first take".
argument-hint: <worker> <instruction>
disable-model-invocation: true
---

Redo: $ARGUMENTS

`T` stands for `node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts"`, run from the user's project folder. If the user named no project and `projects/` holds several, use the most recently changed one and say which.

Current values are under `tracks.<worker>.params` in `projects/<name>/timeline.json`. Turn the instruction into settings and run `T run <name> <worker> --set key=value`. `null` restores a default.

| Worker | Settings (default) |
| - | - |
| words | `language` (auto), `languages` (["ar","fr","en"]), `fullWindow` (false; true is slower but steadier). Single words: `T fix-word <name> <id> <text>` |
| voice | `lufs` (-14), `noiseReduction` in dB (12, 0 turns it off) |
| cutter | `minSilence` in seconds (0.5; higher keeps more pauses). Takes: edit `projects/<name>/takes.json`, then `T takes <name> <file>` |
| colour | `exposure`, `warmth` (0), `contrast` (0.3), each -2 to 2, and `saturation` (1.06, 0 to 2). One grade for the whole clip |
| captions | `size` in px (78, or 88 with the plain template), `bottom` in px from the top (1220, at most 1248), `accent`; with the plain template also `color`, `maxWords` 2 to 4 (3), `maxChars` (20), `keys` to choose highlights ({"w0012":true}) |

Cutter `edits` and words `fixes` hold what the user changed by hand in the studio. They are reapplied on every run. Leave them alone unless the user asks to drop them.

"Bigger" or "smaller" with no number means about 20%.

For "checker", or to check again, follow [checking.md](../edit/checking.md).

For broll, graphics or music, edit `projects/<name>/plan.json` (see [scenes.md](../edit/scenes.md)) and run `T plan <name> projects/<name>/plan.json`. If that file is missing, rebuild it from `tracks.<worker>.params.plan`. A plan that names a cut word is refused: anchor that item to a word still in the edit, or leave it out and say so. To switch looks, run `T template <name> paper` or `plain`; plain needs empty broll and graphics lists.

Then run `T refresh <name>` and `T render <name>` (in the background), then `T check <name> --restart` and look at its frames. Fix only what the change broke, and report what changed.
