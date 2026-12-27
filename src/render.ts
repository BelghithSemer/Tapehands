import fs from "node:fs";
import path from "node:path";
import { compose, HEIGHT, WIDTH, type Composition } from "./compose.ts";
import { frameKeys, plan, type Part } from "./reuse.ts";
import { logEvent } from "./events.ts";
import { mapRange, sourceToOutput, type TimeMap } from "./timemap.ts";
import { DEPENDS_ON, readTimeline, timeMapOf, type Timeline } from "./timeline.ts";
import { ffmpeg, run, tools, replaceFile } from "./tools.ts";
import { ASSETS } from "./assets.ts";
import { renderStamp, stampFile } from "./workers/checker.ts";
import { needsCut, needsWide } from "./paper.ts";
import { gradeFilter, KEY, TONEMAP } from "./workers/colour.ts";
import { loudnessOf } from "./workers/voice.ts";

/** Cut 48 kHz stereo samples on exactly the same frames as the picture. */
export function cutAudio(pcm: Int16Array, map: TimeMap): Int16Array {
  const perFrame = (48000 / map.fps) * 2;
  const fade = 240; // 5 ms, enough to stop a click at a join
  const out = new Int16Array(map.frames * perFrame);
  map.segments.forEach((s, n) => {
    const part = pcm.slice(s.from * perFrame, s.to * perFrame);
    const frames = part.length / 2;
    for (let i = 0; i < Math.min(fade, frames); i++) {
      for (const c of [0, 1]) {
        if (n > 0) part[i * 2 + c] = part[i * 2 + c]! * (i / fade);
        if (n < map.segments.length - 1) part[(frames - 1 - i) * 2 + c] = part[(frames - 1 - i) * 2 + c]! * (i / fade);
      }
    }
    out.set(part, s.out * perFrame);
  });
  return out;
}

function readWav(file: string): Int16Array {
  const b = fs.readFileSync(file);
  const at = b.indexOf("data", 12, "latin1") + 8;
  return new Int16Array(b.buffer.slice(b.byteOffset + at, b.byteOffset + at + ((b.length - at) & ~3)));
}

/** A sound in output time. */
export interface Sound { type: "music" | "sfx"; file: string; gain: number; at: number; length: number }

export function placeSounds(t: Timeline, map: TimeMap): Sound[] {
  return t.tracks.music.items.map((i) => {
    const at = Math.max(0, sourceToOutput(map, i.start)! + i.props.delay);
    const end = i.end >= t.duration - 0.05 ? map.duration : mapRange(map, i).at(-1)!.end;
    return { type: i.type, file: i.props.file, gain: i.props.gain, at, length: end - at };
  });
}

/** Add effects at full level and music that dips under the voice. */
async function mixIn(sounds: Sound[], wav: string): Promise<void> {
  if (!sounds.length) return;
  const music = sounds.filter((i) => i.type === "music");
  const graph = [`[0:a]asplit=${music.length + 1}[voice]${music.map((_, k) => `[side${k}]`).join("")}`];
  let song = 0;
  sounds.forEach((i, k) => {
    const common = `[${k + 1}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${i.gain}dB`;
    const wait = `adelay=${Math.round(i.at * 1000)}:all=1`;
    if (i.type === "sfx") graph.push(`${common},${wait}[m${k}]`);
    else {
      graph.push(`${common},atrim=0:${i.length.toFixed(3)},afade=t=in:d=0.4,afade=t=out:st=${Math.max(0, i.length - 1.2).toFixed(3)}:d=1.2,${wait}[song${k}]`);
      graph.push(`[song${k}][side${song++}]sidechaincompress=threshold=0.03:ratio=5:attack=40:release=450[m${k}]`);
    }
  });
  graph.push(`[voice]${sounds.map((_, k) => `[m${k}]`).join("")}amix=inputs=${sounds.length + 1}:duration=first:normalize=0[mix]`);
  const mixed = `${wav}.mix.wav`;
  await ffmpeg(["-i", wav, ...sounds.flatMap((i) => [...(i.type === "music" ? ["-stream_loop", "-1"] : []), "-i", path.join(ASSETS, i.file)]), "-filter_complex", graph.join(";"), "-map", "[mix]", "-c:a", "pcm_f32le", mixed]);
  replaceFile(mixed, wav);
}

/** The cleaned voice with the cuts made. */
export const cutVoice = (dir: string, t: Timeline, map: TimeMap) => cutAudio(readWav(path.join(dir, t.tracks.voice.items[0]!.props.file)), map);

/** Voice, music and effects at the wanted loudness, in `base.wav`. */
async function buildSound(out: string, samples: Int16Array, sounds: Sound[], target: number): Promise<string> {
  const raw = path.join(out, "cut.s16");
  fs.writeFileSync(raw, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
  const wav = path.join(out, "cut.wav");
  const file = path.join(out, "base.wav");
  await ffmpeg(["-f", "s16le", "-ar", "48000", "-ac", "2", "-i", raw, wav]);
  await mixIn(sounds, wav);
  // Removing pauses shifts the overall loudness slightly, so settle it on the finished edit.
  let gain = target - Number((await loudnessOf(wav)).input_i);
  for (let pass = 0; pass < 3; pass++) {
    await ffmpeg(["-i", wav, "-af", `volume=${gain.toFixed(2)}dB,alimiter=limit=0.8:level=false:latency=true`, "-ar", "48000", "-c:a", "pcm_s16le", file]);
    const miss = target - Number((await loudnessOf(file)).input_i);
    if (Math.abs(miss) < 0.2) break;
    gain += miss;
  }
  fs.rmSync(raw);
  fs.rmSync(wav);
  return file;
}

/** Put picture and sound in one file. It appears only when it is complete. */
async function join(picture: string, sound: string, file: string): Promise<void> {
  const next = `${picture}.out.mp4`;
  await ffmpeg(["-i", picture, "-i", sound, "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-movflags", "+faststart", next]);
  replaceFile(next, file);
}

export async function finish(out: string, samples: Int16Array, sounds: Sound[], target: number, picture: string, file: string): Promise<void> {
  await join(picture, await buildSound(out, samples, sounds, target), file);
}

const WIDE_HEIGHT = 1200;

async function buildPicture(t: Timeline, map: TimeMap, out: string, wide = false): Promise<void> {
  const keep = map.segments.map((s) => `between(n,${s.from},${s.to - 1})`).join("+");
  const tone = t.source.hdr ? TONEMAP : "";
  const grade = t.tracks.colour.items[0];
  const { x, y } = t.source.focus;
  const graph =
    `fps=${t.fps}:start_time=0,select='${keep}',setpts=N/${t.fps}/TB,${tone}` +
    (wide ? `scale=-2:${WIDE_HEIGHT}:flags=lanczos,` : `scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=increase:flags=lanczos,` +
    `crop=${WIDTH}:${HEIGHT}:min(max(iw*${x}-${WIDTH / 2}\\,0)\\,iw-${WIDTH}):min(max(ih*${y}-${HEIGHT / 2}\\,0)\\,ih-${HEIGHT}),`) + `${grade ? `${gradeFilter(grade.props)},` : ""}setsar=1,format=yuv420p`;
  // The filter goes through a file: a long edit would overflow the Windows command line.
  const script = path.join(out, wide ? "wide.filter" : "picture.filter");
  const file = path.join(out, wide ? "base-wide.mp4" : "base.mp4");
  const made = `${t.source.path}|${t.source.bytes}|${graph}`;
  const note = `${file}.txt`;
  if (fs.existsSync(file) && fs.existsSync(note) && fs.readFileSync(note, "utf8") === made) return;
  fs.rmSync(note, { force: true });
  fs.writeFileSync(script, graph);
  await ffmpeg(["-i", t.source.path, "-map", "0:v:0", "-an", "-/filter:v", script, "-r", String(t.fps), "-frames:v", String(map.frames), "-c:v", "libx264", "-preset", "veryfast", "-crf", "14", "-g", "30", "-movflags", "+faststart", file]);
  fs.writeFileSync(note, made);
}

/** The speaker without the green screen, on a transparent background. */
async function buildCutout(t: Timeline, map: TimeMap, out: string): Promise<void> {
  const keep = map.segments.map((s) => `between(n,${s.from},${s.to - 1})`).join("+");
  const grade = t.tracks.colour.items[0];
  const { x, y } = t.source.focus;
  // The key is taken from the untouched picture; only what is left is graded.
  const graph = `[0:v]fps=${t.fps}:start_time=0,select='${keep}',setpts=N/${t.fps}/TB,${KEY},scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=increase:flags=lanczos,crop=${WIDTH}:${HEIGHT}:min(max(iw*${x}-${WIDTH / 2}\\,0)\\,iw-${WIDTH}):min(max(ih*${y}-${HEIGHT / 2}\\,0)\\,ih-${HEIGHT}),format=yuva420p,split[p][q];[q]alphaextract[a];[p]${grade ? `${gradeFilter(grade.props)},` : ""}setsar=1,format=yuv420p[g];[g][a]alphamerge,format=yuva420p[v]`;
  const file = path.join(out, "base-cut.webm"), note = `${file}.txt`, script = path.join(out, "cut.filter");
  const made = `${t.source.path}|${t.source.bytes}|${graph}`;
  if (fs.existsSync(file) && fs.existsSync(note) && fs.readFileSync(note, "utf8") === made) return;
  fs.rmSync(note, { force: true });
  fs.writeFileSync(script, graph);
  await ffmpeg(["-i", t.source.path, "-/filter_complex", script, "-map", "[v]", "-an", "-r", String(t.fps), "-frames:v", String(map.frames), "-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "7", "-row-mt", "1", "-b:v", "0", "-crf", "20", "-g", "30", "-auto-alt-ref", "0", file]);
  fs.writeFileSync(note, made);
}

/** The composition and the cut footage it shows, ready to draw from. */
export async function prepare(dir: string, t: Timeline, map: TimeMap): Promise<Composition & { keys: string[] }> {
  if (!map.frames) throw new Error("the cuts remove the whole video");
  const c = await compose(dir, t);
  await Promise.all([t.source.faceless ? null : buildPicture(t, map, c.out), needsWide(t) ? buildPicture(t, map, c.out, true) : null, needsCut(t) ? buildCutout(t, map, c.out) : null]);
  const source = map.segments.flatMap((s) => Array.from({ length: s.to - s.from }, (_, i) => s.from + i));
  return { ...c, keys: frameKeys(c.pieces, map.frames, t.fps, (f) => source[f]!, c.everything) };
}

export const quiet = () => ({ HYPERFRAMES_NO_TELEMETRY: "1", DO_NOT_TRACK: "1", HYPERFRAMES_FFMPEG_PATH: tools.ffmpeg(), HYPERFRAMES_FFPROBE_PATH: tools.ffprobe() });

/** Draw frames `from` up to `to` with HyperFrames. */
export async function drawFrames(out: string, file: string, fps: number, quality: string, from: number, to: number, frames: number): Promise<void> {
  const range = from === 0 && to === frames ? [] : ["--start", (from / fps).toFixed(6), "--end", (to / fps).toFixed(6)];
  await run(process.execPath, [tools.hyperframes(), "render", out, "--output", file, "--fps", String(fps), "--quality", quality, "--keyframe-interval", "0.5", ...range, "--sdr", "--frames-cache-dir", "off", "--no-best-effort", "--refuse-outside-files"], { echo: Boolean(process.env.TAPEHANDS_VERBOSE), env: quiet() });
}

/** Position of every keyframe, and the number of frames. */
async function framesOf(file: string): Promise<{ frames: number; keyframes: number[]; coding: string }> {
  const { stdout } = await run(tools.ffprobe(), ["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=flags:stream=codec_name,profile,level,width,height,pix_fmt,has_b_frames,time_base", "-of", "json", file]);
  const j = JSON.parse(stdout.toString()) as { packets: { flags: string }[]; streams: object[] };
  return { frames: j.packets.length, keyframes: j.packets.flatMap((p, i) => (p.flags.startsWith("K") ? [i] : [])), coding: JSON.stringify(j.streams[0]) };
}

type Kept = { quality: string; keys: string[]; keyframes: number[] };
export const pictureFile = (dir: string) => path.join(dir, "work", "picture.mp4");
const keptFile = (dir: string) => path.join(dir, "work", "picture.json");

export function keptPicture(dir: string): Kept | null {
  try { return fs.existsSync(pictureFile(dir)) ? JSON.parse(fs.readFileSync(keptFile(dir), "utf8")) as Kept : null; } catch { return null; }
}

/** How the next render would be put together from the last one. */
export function reusable(dir: string, keys: string[], quality: string): Part[] {
  const old = keptPicture(dir);
  return old?.quality === quality ? plan(keys, old.keys, old.keyframes) : [{ from: 0, to: keys.length, copy: null }];
}

/** Join pieces of picture without encoding them again. Refuses pieces that do not fit together. */
export async function assemble(files: { file: string; frames: number }[], to: string): Promise<void> {
  const facts = await Promise.all(files.map((f) => framesOf(f.file)));
  facts.forEach((f, i) => {
    if (f.frames !== files[i]!.frames) throw new Error(`part ${i + 1} has ${f.frames} frames, not ${files[i]!.frames}`);
    if (f.keyframes[0] !== 0 || f.coding !== facts[0]!.coding) throw new Error(`part ${i + 1} does not match the others`);
  });
  const list = `${to}.txt`;
  fs.writeFileSync(list, files.map((f) => `file '${path.resolve(f.file).replaceAll("\\", "/").replaceAll("'", "'\\''")}'`).join("\n"));
  await ffmpeg(["-f", "concat", "-safe", "0", "-i", list, "-map", "0:v:0", "-c", "copy", "-video_track_timescale", "15360", to]);
  fs.rmSync(list);
}

async function buildFrames(dir: string, out: string, fps: number, keys: string[], quality: string, parts: Part[]): Promise<void> {
  const picture = pictureFile(dir);
  const next = path.join(dir, "work", "picture.next.mp4");
  const folder = path.join(dir, "work", "parts");
  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(folder, { recursive: true });
  try {
    if (parts.length === 1 && parts[0]!.copy === null) await drawFrames(out, next, fps, quality, 0, keys.length, keys.length);
    else {
      const files: { file: string; frames: number }[] = [];
      for (const [i, p] of parts.entries()) {
        const file = path.join(folder, `${i}.mp4`);
        if (p.copy === null) await drawFrames(out, file, fps, quality, p.from, p.to, keys.length);
        // Aim just past the keyframe, so rounding cannot land on the one before it.
        else await ffmpeg([...(p.copy ? ["-ss", ((p.copy + 0.3) / fps).toFixed(6)] : []), "-i", picture, "-map", "0:v:0", "-an", "-c", "copy", "-frames:v", String(p.to - p.from), "-avoid_negative_ts", "make_zero", file]);
        files.push({ file, frames: p.to - p.from });
      }
      await assemble(files, next);
    }
    const facts = await framesOf(next);
    if (facts.frames !== keys.length) throw new Error(`the picture has ${facts.frames} frames, not ${keys.length}`);
    fs.rmSync(keptFile(dir), { force: true });
    replaceFile(next, picture);
    fs.writeFileSync(keptFile(dir), JSON.stringify({ quality, keys, keyframes: facts.keyframes } satisfies Kept));
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
    fs.rmSync(next, { force: true });
  }
}

export function assertReady(t: Timeline): void {
  for (const w of ["words", "voice", "cutter", "captions"] as const) {
    if (t.tracks[w].status === "empty") throw new Error(`${w} has not run yet`);
    if (t.tracks[w].status === "stale") throw new Error(`${w} is out of date because ${DEPENDS_ON[w].join(" or ")} changed. Run "refresh" first.`);
  }
  for (const w of ["colour", "broll", "graphics", "music"] as const) if (t.tracks[w].status === "stale") throw new Error(`${w} is out of date. Run "refresh" first.`);
}

export async function render(dir: string, opts: { quality?: string; whole?: boolean } = {}): Promise<string> {
  const t = readTimeline(dir);
  assertReady(t);
  const quality = opts.quality ?? "looks";
  const map = timeMapOf(t);
  fs.rmSync(stampFile(dir), { force: true });
  const out = path.join(dir, "work", "render");
  fs.mkdirSync(out, { recursive: true });
  const [c, sound] = await Promise.all([prepare(dir, t, map), buildSound(out, cutVoice(dir, t, map), placeSounds(t, map), Number(t.tracks.voice.params.lufs ?? -14))]);
  const parts = opts.whole ? [{ from: 0, to: map.frames, copy: null }] : reusable(dir, c.keys, quality);
  const fresh = parts.reduce((n, p) => n + (p.copy === null ? p.to - p.from : 0), 0);
  logEvent(dir, "render", "start", "output.mp4", { frames: map.frames, fresh });
  if (fresh < map.frames) console.log(`drawing   ${(fresh / t.fps).toFixed(1)} s of ${map.duration.toFixed(1)} s; the rest is unchanged`);
  await buildFrames(dir, c.out, t.fps, c.keys, quality, parts).catch(async (e: Error) => {
    if (parts.length === 1) throw e;
    // The shortcut must never cost the result: draw everything instead.
    console.warn(`could not reuse the last render (${e.message}); drawing everything`);
    await buildFrames(dir, c.out, t.fps, c.keys, quality, [{ from: 0, to: map.frames, copy: null }]);
  });
  const file = path.resolve(dir, "output.mp4");
  await join(pictureFile(dir), sound, file);
  fs.writeFileSync(stampFile(dir), renderStamp(t));
  logEvent(dir, "render", "finish", "output.mp4", { seconds: map.duration });
  return file;
}
