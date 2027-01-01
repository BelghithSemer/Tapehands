# Tapehands

A Claude Code plugin that turns a raw clip, or a few screenshots and a computer voice, into an edited vertical reel (1080x1920, 30 fps).

![The Tapehands studio replaying an edit: each worker is a labelled mouse pointer that places its work on the timeline, then the finished reel plays](docs/studio.webp)

*The studio replays how a reel was made, then plays it. Pictures: NASA.*

Nine workers share the edit:

- **Words** writes down what was said, and **Captions** shows it on screen.
- **Voice** cleans the sound, and **Colour** corrects the picture.
- **Cutter** removes silence, false starts and repeated takes.
- **B-roll**, **Graphics** and **Music** add your pictures, titles and sounds.
- **Checker** inspects the finished video and sends mistakes back to be fixed.

You approve a storyboard before rendering, and can correct cuts and words by hand in the studio.

**Privacy.** Video, sound and rendering are processed on your computer, with no extra account or paid service. Claude does see the transcript, still frames and pictures it needs to plan and check the edit, through your own Claude Code. Your source video is never changed.

**Contents:** [Install](#install) · [Make your first reel](#make-your-first-reel) · [Commands](#commands) · [The studio](#the-studio) · [Pictures and a voice](#a-reel-from-pictures-and-a-voice) · [Look and files](#look-pictures-and-music) · [Known limits](#known-limits) · [How it works](#how-it-works)

## Install

Used on Windows 10. macOS and Linux are not tested yet. Allow about 1.5 GB of disk space, plus room for your videos.

1. Install [Node.js](https://nodejs.org) 22.19 or newer, [Git](https://git-scm.com) and [Claude Code](https://code.claude.com/docs/en/quickstart).

2. Get the code and its tools:

   ```powershell
   git clone https://github.com/BelghithSemer/Tapehands.git
   cd Tapehands
   npm ci
   npm run setup
   npm run doctor
   ```

   `setup` downloads these tools, and checks the first three against a known fingerprint. `doctor` confirms that everything is found.

   | Tool | From | Size |
   | - | - | - |
   | FFmpeg 9.1 | github.com/GyanD/codexffmpeg | 119 MB |
   | whisper.cpp 1.8.4 (CPU) | github.com/ggml-org/whisper.cpp | 17 MB |
   | Whisper large-v3-turbo, compressed | huggingface.co/ggerganov/whisper.cpp | 574 MB |
   | Headless Chrome | HyperFrames' installer, into your user cache | varies |

   On macOS or Linux, install `ffmpeg` and `whisper-cpp` with your package manager first.

3. Optional, for reels with a computer voice. This needs Python 3.10 or newer, and downloads Kokoro (354 MB, github.com/thewh1teagle/kokoro-onnx) and its Python packages (11 MB or more):

   ```powershell
   npm run setup -- voice
   ```

### If the code is in OneDrive or Dropbox

Your footage could be uploaded with it. Keep the large and private files elsewhere with a `.env` file beside `package.json`, before you run `setup`:

```
TAPEHANDS_PROJECTS=C:/somewhere/projects
TAPEHANDS_ASSETS=C:/somewhere/assets
TAPEHANDS_TOOLS=C:/somewhere/.tools
```

## Make your first reel

1. Open a terminal in the folder where you keep your videos, and start Claude Code with the plugin:

   ```powershell
   claude --plugin-dir C:\path\to\Tapehands
   ```

2. Ask for the edit. Say what you want in plain words:

   ```text
   /tapehands:edit clip.mp4 --language en Make it 30 seconds, with my logo at the end.
   ```

3. Type `/tapehands:studio` to follow the work in your browser.

4. When Claude shows the storyboard, approve each scene or write what to change.

5. Press **Save video** in the studio. The file is also in `projects/<name>/output.mp4`.

Use `--language ar`, `fr` or `en` when the whole clip is in one language. It is faster and more reliable than detecting it.

## Commands

| In Claude Code | What it does |
| - | - |
| `/tapehands:edit clip.mp4` | Makes a reel from a video or a voice recording |
| `/tapehands:narrate our app, pictures in ./shots` | Makes a reel with no person in it: Claude writes the script and a computer voice reads it |
| `/tapehands:redo captions bigger` | Runs one worker again with an instruction |
| `/tapehands:render` | Exports the video again |
| `/tapehands:studio` | Opens the studio |

Each step is also a command you can run without Claude. This one makes a finished reel, but only cuts silence: it does not choose between takes or plan scenes.

```powershell
node C:\path\to\Tapehands\src\cli.ts edit clip.mp4
```

The examples below shorten that path to `src/cli.ts`. `node src/cli.ts --help` lists everything.

## The studio

A page at http://127.0.0.1:4848/ that only your computer can open. Start it with `/tapehands:studio`, or without Claude:

```powershell
node src/cli.ts studio --open
```

It shows each worker's progress, your files, the transcript, the storyboard, every action, the timeline and the video. Leave it open and it follows along while Claude edits.

- **Replay the edit** (Space) shows how the reel was made, without the waiting.
- **Finished video** plays the last export, with each worker pointing at what it made.
- **Quick preview** plays the original clip with the current cuts and captions, without rendering. It has no colour, pictures or music. A reel without a speaker shows its storyboard instead.
- **Full screen** is the F key.

### Approve the storyboard

Before rendering, Claude makes a still of every scene. In the **Storyboard** tab, approve each one or write what to change, then tell Claude you have answered. An approved scene stays approved until it looks different.

![The Storyboard tab: a still of each scene with its answer](docs/studio-storyboard.png)

### Correct the edit by hand

![The Words tab: the transcript with the pauses that were cut, and one word selected](docs/studio-words.png)

- **Words tab:** click a word or drag over several, then press **Cut** or **Restore**. Double-click a word to fix its spelling. Cut words are crossed out. A dotted line marks words Whisper was unsure of.
- **Cutter row in the timeline:** click a cut, then drag its edges or use the arrow keys. Drag across an empty part to make a new cut. **Play the join** lets you hear it.
- **Undo and Redo:** Ctrl+Z and Ctrl+Y, even after you close the page.

Captions and graphics follow each change at once. Render again to see it in the finished video. Your corrections are kept when the cutter runs again.

## A reel from pictures and a voice

`/tapehands:narrate` writes the script for you. To write it yourself, save it as `script.json`:

```json
{
  "language": "en",
  "voice": "kokoro:af_heart",
  "lines": [
    { "text": "Meet Jupiter.", "pause": 0.4 },
    { "text": "Galileo saw 4 moons in 1610.", "say": "Galileo saw four moons in sixteen ten." }
  ]
}
```

```powershell
node src/cli.ts narrate my-reel script.json
```

- `text` is what the captions show. `say` is only for names and numbers the voice gets wrong.
- Run the same command again after a change. Lines that did not change are not read again.
- Voices: `kokoro:ff_siwis` for French, `kokoro:af_heart` for English, or one that comes with Windows, such as `windows:Microsoft Zira Desktop`. There is no Arabic voice yet; record your own and use `/tapehands:edit`.

## Look, pictures and music

**Your files** go in `assets/`, in the folder you work from: images, clips, music and sounds. Claude places them on words, so they stay in the right place when cuts change.

**Music and sounds** need a `SOURCES.md` beside them that names each file and says where it came from. Tapehands refuses them otherwise. It checks that the note exists, not that it is true.

**The default look** is Paper: cream paper, torn prints, a heavy serif and one red accent. Claude can replace its colours and font and use clean edges, to match a brand. Add `--template plain` to `edit` for captions only.

- **The speaker** can fill the frame, sit in a torn print or a circle, take the lower half of a split screen, or be cut out onto a coloured background (green screen only).
- **Screenshots** can sit in a phone or a browser window, with a zoom or an outline on the part being talked about.
- **Backgrounds** can change with each idea, and a "2 / 5" marker can count steps.

To write a plan yourself, see the [plan format](skills/edit/scenes.md) and the examples for [a speaker](samples/speaker.plan.json) and [a voice only](samples/jupiter.plan.ts).

### Several openings for one reel

Test different first seconds without editing the reel again:

```powershell
node src/cli.ts hook my-reel other-opening.mp4 --name question
node src/cli.ts hooks my-reel --from w0041
```

The first command adds an opening, which becomes a project of its own. The second puts each opening in front of the reel, starting from the word you choose, and saves the videos in `projects/my-reel/hooks/`. `node src/cli.ts transcript my-reel` lists the word numbers.

## Known limits

**Speed, on a 4-core laptop**

- Listening to the clip takes 2 to 3 minutes per minute of video.
- A first render takes 2 to 3 minutes per minute of finished video. Later renders draw only what changed, unless you change the colour, caption style or look.

**Words**

- Read the captions before you publish. Arabic dialects are transcribed roughly: on an Algerian test clip, names and several words were wrong.
- If a sentence switches language in the middle, it may be misspelled or translated.
- Computer voices sometimes mispronounce names.

**Picture**

- Landscape clips are cropped to the centre. Ask Claude to move the crop if the speaker is to one side.
- Only the speaker's colours are corrected, not those of your pictures.
- iPhone HDR clips are converted, but this has not been tried on a real one.

## How it works

`projects/<name>/timeline.json` is the single source of truth, checked on every read and write. Each worker reads all of it and replaces only its own track.

| Worker | How |
| - | - |
| Words | Splits speech at pauses, detects the language of each phrase, runs Whisper, then moves word edges to the real pauses in the sound |
| Voice | Noise reduction, light compression, and loudness set to -14 LUFS |
| Cutter | Code cuts silence between words. Claude picks the takes to drop, and code refuses any cut that would clip a word |
| Colour | One correction for the whole clip, measured from sample frames and kept within limits |
| B-roll, Graphics, Music | Claude plans. Code checks each word, file, licence note and text position. Music dips under the voice |
| Captions | 2 to 4 words at a time with the key word highlighted, right-to-left for Arabic, inside Instagram's safe area |
| Checker | Code measures the file and the position of all text. Claude looks at a frame of every scene. Fixes go to the worker concerned, twice at most |

- **Times are source times.** Only `src/timemap.ts` turns them into output times. Cuts fall on whole frames, so picture and sound stay together.
- **Nothing out of date is rendered.** When something changes, everything built on it is marked `stale`, and `render` refuses to run until you `refresh`.
- **Only what changed is drawn again.** Unchanged stretches are copied from the last render, even if a cut moved them. `render --whole` draws everything.
- **Every action is logged** in `projects/<name>/events.jsonl`. The replay follows this log, but shows each track as it is now, because older versions are not kept.
- **Every render is measured:** size, length, clipped words, missing captions, caption timing, safe area and loudness.

### Tests

```powershell
npm test
npm run typecheck
```

On Windows, you can also measure the Words worker on a spoken clip whose word times are known:

```powershell
node tests/synthetic/make.ts
node src/cli.ts edit samples/synthetic.mp4
node tests/synthetic/accuracy.ts
```

## Third-party licences

- **Installed by npm:** HyperFrames (Apache-2.0), GSAP (its standard no-charge licence), and the Inter, Cairo and Fraunces fonts (SIL Open Font License).
- **Downloaded by `setup`:** FFmpeg (GPL build), whisper.cpp and the Whisper model (MIT).
- **Downloaded by `setup -- voice`:** Kokoro (Apache-2.0) and the packages it needs, among them phonemizer and eSpeak NG (GPL-3.0).
