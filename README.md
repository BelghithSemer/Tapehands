# Tapehands

A Claude Code plugin that turns a raw talking-head clip into an edited vertical reel (1080x1920, 30 fps). Everything runs on your computer: no account, no upload, no paid service. Your source video is only ever read.

**Status: all four phases are built.** Tested on synthetic clips and on two real people, one speaking Algerian Arabic and one Québec French, both filmed in landscape.

## Set up from a clean machine

Tested on Windows 10. You need about 1.5 GB of free disk space, plus room for your videos.

1. Install [Node.js](https://nodejs.org) 22.19 or newer, [Git](https://git-scm.com) and [Claude Code](https://code.claude.com/docs/en/quickstart).
2. Put this repository in a folder that is **not** synced by OneDrive, Dropbox or similar. Otherwise your footage may be uploaded.
3. In that folder:

   ```powershell
   npm ci
   npm run setup
   npm run doctor
   ```

   `setup` downloads, checks and unpacks these into `.tools/`:

   | What | From | Size |
   | - | - | - |
   | FFmpeg 9.1 | github.com/GyanD/codexffmpeg | 119 MB |
   | whisper.cpp 1.8.4 (CPU) | github.com/ggml-org/whisper.cpp | 17 MB |
   | Whisper large-v3-turbo, compressed | huggingface.co/ggerganov/whisper.cpp | 574 MB |
   | Headless Chrome | HyperFrames' installer, into your user cache | varies |

   On macOS or Linux (not tested yet), install `ffmpeg` and `whisper-cpp` with your package manager first. Setup then fetches only the model and Chrome.

4. Start Claude Code with the plugin, from the folder where you keep your videos:

   ```powershell
   claude --plugin-dir C:\path\to\Tapehands
   ```

## Use it

| Command | What it does |
| - | - |
| `/tapehands:edit clip.mp4` | Full pipeline. Claude also removes false starts and repeated takes, and plans the scenes |
| `/tapehands:redo captions bigger` | Re-run one worker with an instruction |
| `/tapehands:render` | Export the MP4 again |
| `/tapehands:studio` | Watch the workers live, correct cuts and words, and replay the edit in your browser |

Results are in `projects/<name>/output.mp4`.

Without Claude, one command still makes a finished reel. It cuts silence but does not choose between takes or plan scenes:

```powershell
node C:\path\to\Tapehands\src\cli.ts edit clip.mp4
```

Add `--language ar`, `fr` or `en` if the whole clip is in one language: it is faster and more reliable than detecting it. Run `node src/cli.ts --help` for everything else.

## The studio

```powershell
node C:\path\to\Tapehands\src\cli.ts studio --open
```

A page on your own computer, at http://127.0.0.1:4848/. It shows each worker's progress, the action log, your assets, the timeline with one tape colour per worker, and the video. Leave it open while Claude edits and it follows along.

- **Space** replays how the reel was made, with one labelled hand per worker. Waiting time is removed. Click a line in the log, or drag the slider, to go to that moment.
- **F** is full screen.
- **Finished video** is the last export. **Quick preview** plays the original clip with the current cuts and captions, before you render. It has no colour, pictures or music.

### Correct the edit by hand

- **Words tab:** click a word or drag over several, then **Cut** or **Restore**. Double-click a word to fix its spelling. Cut words are crossed out; a dotted line marks words Whisper was unsure of.
- **Cutter row:** click a cut, then drag its edges, or move them with the arrow keys. Drag across an empty part of the row to make a new cut. **Play the join** plays across it. Zoom with + and −, or Ctrl and scroll.
- **Undo and Redo** (Ctrl+Z, Ctrl+Y) also work after you close the page.

A word is always kept or removed whole. Captions and graphics follow each change at once. A graphic whose words are cut moves to the next word or steps aside, and returns if you restore them. Your changes stay when the cutter runs again; `run <project> cutter --set edits=[]` removes them all. Render again to see them in the finished video. Your source video is never touched.

The page can change cuts and spelling, and nothing else. It accepts connections from this computer only, and edits only from its own page. The replay follows the real order of events, but shows each track as it is now, because older versions are not kept.

## The Paper template

Cream paper, torn prints, heavy serif, one red accent. It is the default; add `--template plain` for captions only.

- **The speaker** can fill the frame, sit in a torn print, or shrink to a circle over B-roll.
- **Your files** go in `assets/`: images, clips, music and sounds. Claude places them on words, so they follow the edit when cuts change. `node src/cli.ts assets` lists them.
- **Music and sounds** are refused unless a `SOURCES.md` beside them names the file and says where it came from. The program checks that the note exists, not that it is true.
- **No picture?** Give `edit` a voice recording (`.wav`, `.mp3`, `.m4a`) and the template fills the frame.

`skills/edit/scenes.md` describes the plan format. `samples/speaker.plan.json` (a speaker) and `samples/jupiter.plan.ts` (voice only) are full examples:

```powershell
node src/cli.ts plan <project> plan.json
node src/cli.ts render <project>
```

## How it works

`projects/<name>/timeline.json` is the single source of truth, checked with Zod on every read and write. Each worker reads all of it and replaces only its own track, under a lock.

- **Times are source times.** `src/timemap.ts` is the only code that turns them into output times. Cuts are aligned to whole frames, always outwards, so words are never shaved and picture and sound stay together.
- **Stale tracks.** Each track records a fingerprint of the inputs it was built from. If an input changes, even by hand, everything built on it is marked `stale` and `render` refuses to run until you `refresh`.
- **events.jsonl** logs every worker action: time, worker, action, target.

| Worker | How |
| - | - |
| Words | Splits speech at pauses, detects the language of each phrase, runs Whisper with aligned word times, then places word edges on the real pauses in the sound. Retries a phrase if speech has no words, or words repeat |
| Clean voice | FFmpeg noise reduction and light compression, two-pass loudness to -14 LUFS, settled again after the cuts |
| Cutter | Code cuts only true silence between words. Claude picks takes to drop; code turns them into cuts and rejects any that would clip a word |
| Colour | One grade for the whole clip, measured from sample frames: part of any colour cast, black and white points, mid-tones. Corrections are capped |
| B-roll, graphics, music | Claude plans, code checks each word, file, licence note and text position. Music dips under the voice |
| Checker | Code measures the finished file and the position of all text in the real layout. Claude looks at a frame of every scene for spelling, faces and sense. Fixes go to the worker that owns them, then the reel is rendered and checked again, twice at most |
| Captions | 2 to 4 words, key word highlighted, right-to-left when the line is mainly Arabic, inside Instagram's safe area |

`render` ends by measuring the finished file: size, length, clipped words, missing captions, caption timing, safe area and loudness.

## Known limits

- Whisper runs on the CPU, at roughly 2 to 3 minutes per minute of video on a 4-core laptop.
- Arabic dialects are transcribed roughly. On the Algerian test clip, names and several words were wrong, and the slower `fullWindow` mode was no better. Read the captions before you publish. The checker lists places where words may be missing.
- Rendering takes about 3 minutes per minute of finished video.
- Language is detected per phrase. A switch in the middle of a sentence may be misspelled or translated; use `fix-word`.
- Landscape clips are cropped to the centre. Change `source.focus` in timeline.json to move the crop.
- B-roll keeps its own colours; only the speaker is graded.
- iPhone HDR clips are converted before grading, but this has not been tried on a real one.
- A caption has one word only when a sentence does, or when a pause isolates it.

## Tests

```powershell
npm test
npm run typecheck
```

`tests/synthetic/` makes a spoken clip with known word times and compares the Words worker against them (Windows only):

```powershell
node tests/synthetic/make.ts
node src/cli.ts edit samples/synthetic.mp4
node tests/synthetic/accuracy.ts
```

## Licences

HyperFrames: Apache-2.0. GSAP: its standard no-charge licence. Inter and Cairo fonts: SIL Open Font License. FFmpeg (GPL build), whisper.cpp and the Whisper model (MIT) are downloaded, not included.
