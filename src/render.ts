import fs from "node:fs";
import path from "node:path";
import { compose, HEIGHT, WIDTH } from "./compose.ts";
import { logEvent } from "./events.ts";
import { mapRange, sourceToOutput, type TimeMap } from "./timemap.ts";
import { DEPENDS_ON, readTimeline, timeMapOf, type Timeline } from "./timeline.ts";
import { ffmpeg, run, tools } from "./tools.ts";
import { ASSETS } from "./assets.ts";
import { renderStamp, stampFile } from "./workers/checker.ts";
import { needsWide } from "./paper.ts";
import { gradeFilter, TONEMAP } from "./workers/colour.ts";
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

/** Add effects at full level and music that dips under the voice. */
async function mixIn(t: Timeline, map: TimeMap, wav: string): Promise<void> {
  const items = t.tracks.music.items;
  if (!items.length) return;
  const music = items.filter((i) => i.type === "music");
  const graph = [`[0:a]asplit=${music.length + 1}[voice]${music.map((_, k) => `[side${k}]`).join("")}`];
  let song = 0;
  items.forEach((i, k) => {
    const at = Math.max(0, sourceToOutput(map, i.start)! + i.props.delay);
    const common = `[${k + 1}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${i.props.gain}dB`;
    const wait = `adelay=${Math.round(at * 1000)}:all=1`;
    if (i.type === "sfx") graph.push(`${common},${wait}[m${k}]`);
    else {
      const length = (i.end >= t.duration - 0.05 ? map.duration : mapRange(map, i).at(-1)!.end) - at;
      graph.push(`${common},atrim=0:${length.toFixed(3)},afade=t=in:d=0.4,afade=t=out:st=${Math.max(0, length - 1.2).toFixed(3)}:d=1.2,${wait}[song${k}]`);
      graph.push(`[song${k}][side${song++}]sidechaincompress=threshold=0.03:ratio=5:attack=40:release=450[m${k}]`);
    }
  });
  graph.push(`[voice]${items.map((_, k) => `[m${k}]`).join("")}amix=inputs=${items.length + 1}:duration=first:normalize=0[mix]`);
  const mixed = `${wav}.mix.wav`;
  await ffmpeg(["-i", wav, ...items.flatMap((i) => [...(i.type === "music" ? ["-stream_loop", "-1"] : []), "-i", path.join(ASSETS, i.props.file)]), "-filter_complex", graph.join(";"), "-map", "[mix]", "-c:a", "pcm_f32le", mixed]);
  fs.renameSync(mixed, wav);
}

async function buildSound(dir: string, t: Timeline, map: TimeMap, out: string): Promise<void> {
  const v = t.tracks.voice.items[0]!;
  const raw = path.join(out, "cut.s16");
  const samples = cutAudio(readWav(path.join(dir, v.props.file)), map);
  fs.writeFileSync(raw, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
  const wav = path.join(out, "cut.wav");
  await ffmpeg(["-f", "s16le", "-ar", "48000", "-ac", "2", "-i", raw, wav]);
  await mixIn(t, map, wav);
  // Removing pauses shifts the overall loudness slightly, so settle it on the finished edit.
  const target = Number(t.tracks.voice.params.lufs ?? -14);
  let gain = target - Number((await loudnessOf(wav)).input_i);
  for (let pass = 0; pass < 3; pass++) {
    await ffmpeg(["-i", wav, "-af", `volume=${gain.toFixed(2)}dB,alimiter=limit=0.8:level=false:latency=true`, "-ar", "48000", "-c:a", "pcm_s16le", path.join(out, "base.wav")]);
    const miss = target - Number((await loudnessOf(path.join(out, "base.wav"))).input_i);
    if (Math.abs(miss) < 0.2) break;
    gain += miss;
  }
  fs.rmSync(raw);
  fs.rmSync(wav);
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
  fs.writeFileSync(script, graph);
  await ffmpeg(["-i", t.source.path, "-map", "0:v:0", "-an", "-/filter:v", script, "-r", String(t.fps), "-frames:v", String(map.frames), "-c:v", "libx264", "-preset", "veryfast", "-crf", "14", "-g", "30", "-movflags", "+faststart", path.join(out, wide ? "base-wide.mp4" : "base.mp4")]);
}

export async function render(dir: string, opts: { quality?: string } = {}): Promise<string> {
  const t = readTimeline(dir);
  for (const w of ["words", "voice", "cutter", "captions"] as const) {
    if (t.tracks[w].status === "empty") throw new Error(`${w} has not run yet`);
    if (t.tracks[w].status === "stale") throw new Error(`${w} is out of date because ${DEPENDS_ON[w].join(" or ")} changed. Run "refresh" first.`);
  }
  for (const w of ["colour", "broll", "graphics", "music"] as const) if (t.tracks[w].status === "stale") throw new Error(`${w} is out of date. Run "refresh" first.`);
  const map = timeMapOf(t);
  if (!map.frames) throw new Error("the cuts remove the whole video");
  fs.rmSync(stampFile(dir), { force: true });
  const out = await compose(dir, t);
  logEvent(dir, "render", "start", "output.mp4", { frames: map.frames });
  await Promise.all([t.source.faceless ? null : buildPicture(t, map, out), needsWide(t) ? buildPicture(t, map, out, true) : null, buildSound(dir, t, map, out)]);
  const file = path.resolve(dir, "output.mp4");
  await run(process.execPath, [tools.hyperframes(), "render", out, "--output", file, "--fps", String(t.fps), "--quality", opts.quality ?? "looks", "--sdr", "--frames-cache-dir", "off", "--no-best-effort", "--refuse-outside-files"], {
    echo: Boolean(process.env.TAPEHANDS_VERBOSE),
    env: { HYPERFRAMES_NO_TELEMETRY: "1", DO_NOT_TRACK: "1", HYPERFRAMES_FFMPEG_PATH: tools.ffmpeg(), HYPERFRAMES_FFPROBE_PATH: tools.ffprobe() },
  });
  fs.writeFileSync(stampFile(dir), renderStamp(t));
  logEvent(dir, "render", "finish", "output.mp4", { seconds: map.duration });
  return file;
}
