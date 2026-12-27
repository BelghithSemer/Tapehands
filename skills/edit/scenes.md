# Scene plan

`projects/<name>/plan.json` holds up to three lists: `broll`, `graphics`, `music`. A list you leave out stays as it is; `[]` clears it. It may also hold a `look`.

Every item is `{ "type", "at", "until", "props" }`. `at` and `until` are words copied exactly from the transcript, id and text: `"w0012:silence"`. Leave `until` out to stay until the end. Words that were cut cannot be used.

Canvas: 1080x1920. `x`, `y` are the item's centre, `w` its width, all in pixels.

- Text goes between y 269 and 1110. Captions sit at about 1110 to 1220. Below 1250 use pictures only.
- During a `split`, text goes between y 269 and 760: captions move up to the join, about y 790 to 1010.
- Keep text between x 65 and 1015, and off the speaker's face.

Shared props: `x`, `y`, `w`, `rotate` (degrees), `layer` (0 to 9, higher is in front), `delay` (seconds), `enter` (`pop`, `rise`, `drop`, `left`, `right`, `fade`).

| List | Type | Own props |
| - | - | - |
| broll | `image`, `clip` | `file` (inside `assets/`), `shape` (`torn`, `circle`, `full`, `half`, `phone`, `window`, `plain`), `ratio` (height / width of the picture), `focus` `{x, y, zoom, delay}`, `mark` `{x, y, w, h, delay}`, `crop` `{x, y, zoom}`, `move` (`none`, `zoom-in`, `zoom-out`, `spin`), `from` (seconds into a clip) |
| graphics | `title` | `text` (`*word*` takes the accent colour), `size` |
| graphics | `label` | `text`, `size` (at most 120): a red tag |
| graphics | `count` | `from`, `to`, `prefix`, `suffix`, `size`, `seconds` |
| graphics | `row` | `file`, `count`, `every`: one cut-out repeated in a line |
| graphics | `ground` | `tone` (`light`, `dark`, `bold`) and nothing else: the background |
| graphics | `steps` | `now`, `of`, optional `text` and `y` (default 300) and nothing else: "2 / 5" with a bar |
| graphics | `speaker` | `layout` only, plus optional `focusY` (height of the face, 0 to 1) and `zoom` |
| music | `music`, `sfx` | `file`, `gain` in dB (music about -10, effects about -9), `delay` (may be negative) |

Speaker layouts: `full` (default whenever nothing is planned), `card` (torn print on cream paper), `corner` (small circle at the top right, for use over `full` B-roll), `split` (speaker in the lower half, captions on the join). Fill the upper half of a `split` with a `half` picture or clip, or with torn prints and titles; never leave it empty. If the caption touches the hair, lower `focusY`.

`cutout` stands the speaker on the `ground` without their background. It needs a clip filmed in front of a green screen; the command refuses others. Put titles between y 269 and 640, or behind the head with `layer` 1.

`phone` and `window` draw a device around a screenshot. `plain` draws nothing around it, for a logo or another picture with a transparent background. `focus` moves closer to a point of the picture and `mark` outlines a part of it; both are shares of the picture from 0 to 1, and `focus` cannot be used with `move`.

`look` sets the colours, any of: `light`, `dark`, `bold`, `ink` (text on light), `paper` (text on dark, and strips), `accent` (on light), `accentOnDark`, `textOnBold` as `#rrggbb`, `font` (`serif`, `sans`), `edges` (`torn`, `clean`), `captions` (`low`, `top`). With `top`, captions sit at about y 390 to 500, `steps` go above them and other text goes between 516 and 1248.

When one `ground` follows another, the new page pushes the old one up. Everything whose `at` or `until` is the same word as the change moves with its page, so start and end a scene's items on exactly the words its `ground` uses. For a brand, take the colours from its own pictures, with `sans` and `clean`. Text must stay easy to read on its ground.

`x`, `y`, `w` are still required with `shape: "full"`: use 540, 960, 1080. With `half`: 540, 466, 1080.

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
