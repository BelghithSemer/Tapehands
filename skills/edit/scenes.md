# Scene plan

`projects/<name>/plan.json` holds up to three lists: `broll`, `graphics`, `music`. A list you leave out stays as it is; `[]` clears it.

Every item is `{ "type", "at", "until", "props" }`. `at` and `until` are words copied exactly from the transcript, id and text: `"w0012:silence"`. Leave `until` out to stay until the end. Words that were cut cannot be used.

Canvas: 1080x1920. `x`, `y` are the item's centre, `w` its width, all in pixels.

- Text goes between y 269 and 1110. Captions sit at about 1110 to 1220. Below 1250 use pictures only.
- Keep text between x 65 and 1015, and off the speaker's face.

Shared props: `x`, `y`, `w`, `rotate` (degrees), `layer` (0 to 9, higher is in front), `delay` (seconds), `enter` (`pop`, `rise`, `drop`, `left`, `right`, `fade`).

| List | Type | Own props |
| - | - | - |
| broll | `image`, `clip` | `file` (inside `assets/`), `shape` (`torn`, `circle`, `full`), `ratio` (height / width, torn only), `crop` `{x, y, zoom}`, `move` (`none`, `zoom-in`, `zoom-out`, `spin`), `from` (seconds into a clip) |
| graphics | `title` | `text` (`*word*` takes the accent colour), `size` |
| graphics | `label` | `text`, `size` (at most 120): a red tag |
| graphics | `count` | `from`, `to`, `prefix`, `suffix`, `size`, `seconds` |
| graphics | `row` | `file`, `count`, `every`: one cut-out repeated in a line |
| graphics | `speaker` | `layout` only, plus optional `focusY` (height of the face, 0 to 1) and `zoom` |
| music | `music`, `sfx` | `file`, `gain` in dB (music about -10, effects about -9), `delay` (may be negative) |

Speaker layouts: `full` (default whenever nothing is planned), `card` (torn print on cream paper), `corner` (small circle at the top right, for use over `full` B-roll).

`x`, `y`, `w` are still required with `shape: "full"`: use 540, 960, 1080.

Clips must be long enough for the time they are on screen.

Example:

```json
{
  "broll": [
    { "type": "clip", "at": "w0019:cut", "until": "w0027:First,", "props": { "file": "desk.mp4", "shape": "full", "x": 540, "y": 960, "w": 1080 } }
  ],
  "graphics": [
    { "type": "speaker", "at": "w0019:cut", "until": "w0027:First,", "props": { "layout": "corner", "focusY": 0.38, "zoom": 1.7 } },
    { "type": "title", "at": "w0021:silence", "until": "w0027:First,", "props": { "x": 370, "y": 390, "w": 560, "text": "Cut the *silence*", "size": 100, "enter": "left", "layer": 5 } }
  ],
  "music": [
    { "type": "music", "at": "w0001:Most", "props": { "file": "music/calm.mp3", "gain": -10 } }
  ]
}
```
