import path from "node:path";
import { captionStyle, HEIGHT, placeCaptions, SAFE, WIDTH } from "./compose.ts";
import { sourceToOutput } from "./timemap.ts";
import { readTimeline, timeMapOf } from "./timeline.ts";
import { pcm, probe } from "./tools.ts";
import { clippedWords } from "./workers/cutter.ts";
import { loudnessOf } from "./workers/voice.ts";

export interface Check { name: string; ok: boolean; detail: string }

/** Lag of `b` behind `a` in seconds, by cross-correlating the first stretch of sound. */
export function lag(a: Int16Array, b: Int16Array, rate: number, max = 0.25): number {
  const reach = Math.round(max * rate);
  const n = Math.min(a.length, b.length, rate * 20) - reach * 2;
  let best = 0, top = -Infinity;
  for (let d = -reach; d <= reach; d++) {
    let sum = 0;
    for (let i = reach; i < reach + n; i += 3) sum += a[i]! * b[i + d]!;
    if (sum > top) { top = sum; best = d; }
  }
  return best / rate;
}

/** Facts about the finished file, measured from the file itself. */
export async function verify(dir: string): Promise<Check[]> {
  const t = readTimeline(dir);
  const map = timeMapOf(t);
  const file = path.join(dir, "output.mp4");
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });

  const p = await probe(file);
  add("format", p.width === WIDTH && p.height === HEIGHT && Math.abs(p.fps - 30) < 0.01, `${p.width}x${p.height}, ${p.fps.toFixed(2)} fps`);
  add("length", Math.abs(p.duration - map.duration) < 0.1, `${p.duration.toFixed(2)} s, expected ${map.duration.toFixed(2)} s`);

  const clipped = clippedWords(t.tracks.words.items, t.tracks.cutter.items, t.duration, t.fps);
  add("no clipped words", clipped.length === 0, clipped.map((w) => w.props.text).join(", ") || `${t.tracks.words.items.length} words, ${t.tracks.cutter.items.length} cuts`);

  const shown = new Set(t.tracks.captions.items.flatMap((c) => c.props.words.map((w) => w.id)));
  const spoken = t.tracks.words.items.filter((w) => sourceToOutput(map, (w.start + w.end) / 2) !== null);
  const missing = spoken.filter((w) => !shown.has(w.id));
  add("every spoken word captioned", missing.length === 0, missing.map((w) => w.props.text).join(", ") || `${spoken.length} words`);

  const soundLag = lag(await pcm(path.join(dir, "work/render/base.wav"), 8000), await pcm(file, 8000), 8000);
  const placed = placeCaptions(t);
  const worst = Math.max(0, ...t.tracks.captions.items.map((c, i) => Math.abs(placed[i]!.start - (sourceToOutput(map, c.props.words[0]!.start)! + soundLag))));
  add("captions within 100 ms of word times", worst <= 0.1, `worst ${(worst * 1000).toFixed(0)} ms, sound offset in the file ${(soundLag * 1000).toFixed(1)} ms`);
  add("captions do not overlap", placed.every((c, i) => c.end > c.start && (i === 0 || c.start >= placed[i - 1]!.end - 1e-6)), `${placed.length} captions`);

  const s = captionStyle(t.tracks.captions.params);
  add("captions in the safe area", s.bottom <= SAFE.bottom, `bottom edge at ${s.bottom} of ${HEIGHT}, limit ${SAFE.bottom}`);

  const target = Number(t.tracks.voice.params.lufs ?? -14);
  const l = await loudnessOf(file);
  add("loudness", Math.abs(Number(l.input_i) - target) <= 1 && Number(l.input_tp) <= -0.5, `${l.input_i} LUFS, peak ${l.input_tp} dBTP`);
  return checks;
}
