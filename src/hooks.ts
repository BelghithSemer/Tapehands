import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { HEIGHT, placeCaptions, WIDTH } from "./compose.ts";
import { logEvent } from "./events.ts";
import { assemble, cutVoice, drawFrames, finish, keptPicture, pictureFile, placeSounds, prepare, render, type Sound } from "./render.ts";
import { readTimeline, timeMapOf, type Timeline } from "./timeline.ts";
import { ffmpeg, probe } from "./tools.ts";
import { refresh } from "./work.ts";
import type { Check } from "./verify.ts";
import { renderStamp, stampFile } from "./workers/checker.ts";
import { loudnessOf } from "./workers/voice.ts";

/** Other openings for a reel. Each is a small project of its own; the rest of the reel is shared. */
const Hooks = z.strictObject({
  /** The word of the main reel at which it takes over. Null: its beginning. */
  from: z.string().regex(/^w\d+$/).nullable(),
  hooks: z.array(z.string().min(1)),
});
export type Hooks = z.infer<typeof Hooks>;
const hooksFile = (dir: string) => path.join(dir, "hooks.json");
export const hookVideo = (dir: string, hook: string) => path.join(dir, "hooks", `${hook}.mp4`);

export function readHooks(dir: string): Hooks {
  if (!fs.existsSync(hooksFile(dir))) return { from: null, hooks: [] };
  return Hooks.parse(JSON.parse(fs.readFileSync(hooksFile(dir), "utf8")));
}
export const saveHooks = (dir: string, h: Hooks) => fs.writeFileSync(hooksFile(dir), JSON.stringify(h, null, 1) + "\n");

/** The output frame at which the main reel takes over: just before the word, with no earlier caption on screen. */
export function joinFrame(t: Timeline, from: string | null): number {
  if (from === null) return 0;
  const items = t.tracks.captions.items;
  const k = items.findIndex((c) => c.props.words[0]?.id === from);
  if (k < 0) {
    const word = t.tracks.words.items.find((w) => w.id === from);
    if (!word) throw new Error(`there is no word ${from}`);
    const near = items.filter((c) => c.start >= word.start - 6 && c.start <= word.start + 6).map((c) => `${c.props.words[0]!.id}:${c.props.words[0]!.text}`);
    throw new Error(`"${word.props.text}" does not begin a caption, so the join would show half of one. Nearby words that do: ${near.join(" ")}`);
  }
  const placed = placeCaptions(t);
  const first = Math.round(placed[k]!.start * t.fps);
  return Math.max(0, first - 3, k ? Math.round(placed[k - 1]!.end * t.fps) : 0);
}

/** One song runs through the whole reel. Effects stay with the picture they belong to. */
export function joinSounds(hook: Sound[], body: Sound[], hookLength: number, join: number): Sound[] {
  const shift = hookLength - join;
  const rest = body.flatMap((s): Sound[] => {
    if (s.type === "sfx") return s.at >= join - 0.2 ? [{ ...s, at: s.at + shift }] : [];
    const end = s.at + s.length + shift;
    // A song that is already playing when the main reel takes over starts with the hook instead.
    const at = s.at <= join + 0.5 ? 0 : s.at + shift;
    return end > hookLength + 0.5 ? [{ ...s, at, length: end - at }] : [];
  });
  const song = rest.some((s) => s.type === "music" && s.at === 0);
  return [...hook.filter((s) => s.type === "sfx" || !song), ...rest];
}

async function rendered(dir: string, quality: string): Promise<void> {
  await refresh(dir);
  const fresh = fs.existsSync(stampFile(dir)) && fs.readFileSync(stampFile(dir), "utf8") === renderStamp(readTimeline(dir)) && keptPicture(dir)?.quality === quality && fs.existsSync(path.join(dir, "output.mp4"));
  if (!fresh) { console.log(`rendering ${path.basename(dir)}`); await render(dir, { quality }); }
}

/** Put every hook in front of the reel. The reel itself is copied, not drawn again. */
export async function renderHooks(dir: string, projects: string, quality = "looks"): Promise<{ file: string; checks: Check[] }[]> {
  const { from, hooks } = readHooks(dir);
  if (!hooks.length) throw new Error("this reel has no hooks yet. Add one with \"hook\".");
  await refresh(dir);
  joinFrame(readTimeline(dir), from);
  await rendered(dir, quality);
  for (const h of hooks) await rendered(path.join(projects, h), quality);

  const t = readTimeline(dir);
  const map = timeMapOf(t);
  const join = joinFrame(t, from);
  const work = path.join(dir, "work", "hooks");
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(path.join(dir, "hooks"), { recursive: true });
  try {
    // A copy has to begin on a keyframe. The few frames before it are drawn.
    const key = keptPicture(dir)!.keyframes.find((k) => k >= join) ?? map.frames;
    const rest: { file: string; frames: number }[] = [];
    if (key > join) {
      const { out } = await prepare(dir, t, map);
      await drawFrames(out, path.join(work, "start.mp4"), t.fps, quality, join, key, map.frames);
      rest.push({ file: path.join(work, "start.mp4"), frames: key - join });
    }
    if (key < map.frames) {
      await ffmpeg([...(key ? ["-ss", ((key + 0.3) / t.fps).toFixed(6)] : []), "-i", pictureFile(dir), "-map", "0:v:0", "-an", "-c", "copy", "-avoid_negative_ts", "make_zero", path.join(work, "rest.mp4")]);
      rest.push({ file: path.join(work, "rest.mp4"), frames: map.frames - key });
    }
    const voice = cutVoice(dir, t, map);
    const perFrame = (48000 / t.fps) * 2;
    const done: { file: string; checks: Check[] }[] = [];
    for (const name of hooks) {
      const hook = path.join(projects, name);
      const h = readTimeline(hook);
      const hm = timeMapOf(h);
      logEvent(dir, "render", "hook", `hooks/${name}.mp4`);
      const picture = path.join(work, "picture.mp4");
      await assemble([{ file: pictureFile(hook), frames: hm.frames }, ...rest], picture);
      const [a, b] = [cutVoice(hook, h, hm), voice.slice(join * perFrame)];
      // 5 ms fades, so the join does not click.
      for (let i = 0; i < 480; i++) { a[a.length - 1 - i]! *= (i >> 1) / 240; if (join) b[i]! *= (i >> 1) / 240; }
      const sound = new Int16Array(a.length + b.length);
      sound.set(a);
      sound.set(b, a.length);
      const file = hookVideo(dir, name);
      const target = Number(t.tracks.voice.params.lufs ?? -14);
      await finish(work, sound, joinSounds(placeSounds(h, hm), placeSounds(t, map), hm.duration, join / t.fps), target, picture, file);
      const [p, loud] = await Promise.all([probe(file), loudnessOf(file)]);
      const length = hm.duration + (map.frames - join) / t.fps;
      done.push({ file, checks: [
        { name: "format", ok: p.width === WIDTH && p.height === HEIGHT && Math.abs(p.fps - t.fps) < 0.01, detail: `${p.width}x${p.height}, ${p.fps.toFixed(2)} fps` },
        { name: "length", ok: Math.abs(p.duration - length) < 0.1, detail: `${p.duration.toFixed(2)} s, expected ${length.toFixed(2)} s` },
        { name: "loudness", ok: Math.abs(Number(loud.input_i) - target) <= 1 && Number(loud.input_tp) <= -0.5, detail: `${Number(loud.input_i).toFixed(2)} LUFS, peak ${Number(loud.input_tp).toFixed(2)} dBTP` },
      ] });
    }
    return done;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
