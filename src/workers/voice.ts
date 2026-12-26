import path from "node:path";
import { measure } from "../audio.ts";
import type { Timeline, Voice } from "../timeline.ts";
import { ffmpeg, pcm } from "../tools.ts";

export interface LoudnormStats { input_i: string; input_tp: string; input_lra: string; input_thresh: string; target_offset: string }

export async function loudnessOf(file: string, before = "", target = "I=-14:TP=-1.5:LRA=11"): Promise<LoudnormStats> {
  const { stderr } = await ffmpeg(["-i", file, "-map", "0:a:0", "-af", `${before}loudnorm=${target}:print_format=json`, "-f", "null", "-"]);
  return JSON.parse(stderr.slice(stderr.lastIndexOf("{"), stderr.lastIndexOf("}") + 1)) as LoudnormStats;
}

export async function voice(dir: string, t: Timeline, params: Record<string, unknown>): Promise<Voice[]> {
  const target = (params.lufs as number | undefined) ?? -14;
  const reduction = (params.noiseReduction as number | undefined) ?? 12;
  const level = measure(await pcm(t.source.path));
  const floor = Math.round(Math.min(-20, Math.max(-80, level.floor)));
  const denoise = reduction > 0 ? `afftdn=nr=${reduction}:nf=${floor},` : "";
  const clean = `aresample=48000:async=1:first_pts=0,aformat=channel_layouts=mono,highpass=f=70,${denoise}acompressor=threshold=-24dB:ratio=2:attack=8:release=160,aformat=channel_layouts=stereo,`;
  const goal = `I=${target}:TP=-1.5:LRA=11`;
  const s = await loudnessOf(t.source.path, clean, goal);
  if (!Number.isFinite(Number(s.input_i))) throw new Error("the clip has no audible sound");
  const file = path.join("work", "voice.wav");
  await ffmpeg([
    "-i", t.source.path, "-map", "0:a:0", "-af",
    `${clean}loudnorm=${goal}:linear=true:measured_I=${s.input_i}:measured_TP=${s.input_tp}:measured_LRA=${s.input_lra}:measured_thresh=${s.input_thresh}:offset=${s.target_offset},aresample=48000`,
    "-c:a", "pcm_s16le", path.join(dir, file),
  ]);
  const after = await loudnessOf(path.join(dir, file));
  return [{ id: "voice", start: 0, end: t.duration, type: "voice", props: { file: file.replaceAll("\\", "/"), lufs: Number(after.input_i), noiseFloorDb: floor } }];
}
