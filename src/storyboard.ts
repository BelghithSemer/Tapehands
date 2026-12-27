import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { logEvent } from "./events.ts";
import { assertReady, prepare, quiet } from "./render.ts";
import { mapRange, outputToSource } from "./timemap.ts";
import { readTimeline, timeMapOf, type Timeline } from "./timeline.ts";
import { ffmpeg, run, tools, replaceFile } from "./tools.ts";
import { renderStamp, stretches } from "./workers/checker.ts";

/** One still per scene, to be agreed on before anything is rendered. */
const Scene = z.strictObject({
  /** Names the picture. It changes whenever the scene looks different, and the answer is then asked again. */
  look: z.string().regex(/^[0-9a-f]{16}$/),
  /** Seconds in the finished video, and the matching moment of the source. */
  start: z.number(), end: z.number(), source: z.number(),
  said: z.string(),
  state: z.enum(["open", "approved", "change"]),
  note: z.string().max(500),
});
const Storyboard = z.strictObject({ made: z.string(), scenes: z.array(Scene) });
export type Storyboard = z.infer<typeof Storyboard>;

export const Answer = z.strictObject({
  /** One scene, or every scene that has no change request. */
  look: z.union([z.literal("all"), Scene.shape.look]),
  state: Scene.shape.state,
  note: Scene.shape.note.transform((s) => s.trim()).default(""),
}).refine((a) => a.state !== "change" || (a.note && a.look !== "all"), { message: "say what to change" });
export type Answer = z.infer<typeof Answer>;

export const boardFile = (dir: string) => path.join(dir, "storyboard.json");
const pictures = (dir: string) => path.join(dir, "work", "storyboard");
export const stillFile = (dir: string, look: string) => path.join(pictures(dir), `${look}.jpg`);

export function readStoryboard(dir: string): Storyboard | null {
  try { return Storyboard.parse(JSON.parse(fs.readFileSync(boardFile(dir), "utf8"))); } catch { return null; }
}

function save(dir: string, b: Storyboard): void {
  const next = `${boardFile(dir)}.${process.pid}.tmp`;
  fs.writeFileSync(next, JSON.stringify(b, null, 1) + "\n");
  replaceFile(next, boardFile(dir));
}

export const isCurrent = (b: Storyboard, t: Timeline) => b.made === renderStamp(t);

/** Make the stills that are new. Answers stay with every scene that still looks the same. */
export async function storyboard(dir: string): Promise<Storyboard> {
  const t = readTimeline(dir);
  assertReady(t);
  const map = timeMapOf(t);
  const old = readStoryboard(dir);
  logEvent(dir, "storyboard", "start", "storyboard.json");
  const c = await prepare(dir, t, map);
  const spans = stretches(t).map(([start, end]) => {
    const frame = Math.min(map.frames - 1, Math.round((start + (end - start) * 0.65) * t.fps));
    return { start, end, frame, look: c.keys[frame]! };
  });
  fs.mkdirSync(pictures(dir), { recursive: true });
  const missing = [...new Map(spans.filter((s) => !fs.existsSync(stillFile(dir, s.look))).map((s) => [s.look, s])).values()].sort((a, b) => a.frame - b.frame);
  if (missing.length) {
    const shots = path.join(dir, "work", "stills");
    fs.rmSync(shots, { recursive: true, force: true });
    // Just past the start of the frame, so rounding cannot show the one before it.
    const at = missing.map((s) => ((s.frame + 0.1) / t.fps).toFixed(4));
    await run(process.execPath, [tools.hyperframes(), "snapshot", c.out, "--at", at.join(","), "--no-end", "--output", shots], { env: quiet() });
    const time = (f: string) => Number(/at-([\d.]+)s\.png$/.exec(f)?.[1]);
    const files = fs.readdirSync(shots).filter((f) => Number.isFinite(time(f))).sort((a, b) => time(a) - time(b));
    if (files.length !== missing.length) throw new Error(`expected ${missing.length} stills but got ${files.length}`);
    await Promise.all(missing.map((s, i) => ffmpeg(["-i", path.join(shots, files[i]!), "-vf", "scale=540:-2:flags=lanczos,format=yuvj420p", "-frames:v", "1", "-update", "1", "-q:v", "3", stillFile(dir, s.look)])));
    fs.rmSync(shots, { recursive: true, force: true });
  }
  const spoken = t.tracks.words.items.flatMap((w) => { const r = mapRange(map, w)[0]; return r ? [{ mid: (r.start + r.end) / 2, text: w.props.text }] : []; });
  const known = new Map(old?.scenes.map((s) => [s.look, s]));
  // The answer is read again here: someone may have replied in the studio while the stills were made.
  for (const s of readStoryboard(dir)?.scenes ?? []) known.set(s.look, s);
  const board: Storyboard = {
    made: renderStamp(t),
    scenes: spans.map((s) => ({
      look: s.look, start: Math.round(s.start * 100) / 100, end: Math.round(s.end * 100) / 100,
      source: Math.round(outputToSource(map, Math.min(s.frame / t.fps, map.duration - 0.05)) * 100) / 100,
      said: spoken.filter((w) => w.mid >= s.start && w.mid < s.end).map((w) => w.text).join(" "),
      state: known.get(s.look)?.state ?? "open", note: known.get(s.look)?.note ?? "",
    })),
  };
  save(dir, board);
  const used = new Set(board.scenes.map((s) => `${s.look}.jpg`));
  for (const f of fs.readdirSync(pictures(dir))) if (/^[0-9a-f]{16}\.jpg$/.test(f) && !used.has(f)) fs.rmSync(path.join(pictures(dir), f));
  logEvent(dir, "storyboard", "finish", "storyboard.json", { scenes: board.scenes.length, fresh: missing.length });
  return board;
}

/** Approve a scene, or ask for a change. */
export function answer(dir: string, a: Answer): Storyboard {
  const b = readStoryboard(dir);
  if (!b) throw new Error("there is no storyboard yet");
  const hit = b.scenes.filter((s) => (a.look === "all" ? s.state !== "change" : s.look === a.look));
  if (!hit.length) throw new Error("that scene has changed. Look at the new storyboard first.");
  for (const s of hit) Object.assign(s, { state: a.state, note: a.state === "change" ? a.note : "" });
  save(dir, b);
  logEvent(dir, "storyboard", a.state === "approved" ? "approve" : a.state === "change" ? "ask-change" : "reopen", "storyboard.json", { scenes: hit.length, ...(a.look === "all" ? {} : { start: hit[0]!.source }), ...(a.note ? { note: a.note } : {}) });
  return b;
}

export function describeBoard(dir: string, b: Storyboard): string {
  const mark = { open: "no answer", approved: "approved ", change: "CHANGE   " };
  const lines = b.scenes.map((s, i) => `${String(i + 1).padStart(2)}  ${s.start.toFixed(1).padStart(5)} to ${s.end.toFixed(1).padStart(5)} s  ${mark[s.state]}  ${s.said.slice(0, 80)}${s.note ? `\n      note: ${s.note}` : ""}\n      ${stillFile(dir, s.look)}`);
  const n = (state: string) => b.scenes.filter((s) => s.state === state).length;
  return `${lines.join("\n")}\n\n${b.scenes.length} scenes: ${n("approved")} approved, ${n("change")} to change, ${n("open")} without an answer`;
}
