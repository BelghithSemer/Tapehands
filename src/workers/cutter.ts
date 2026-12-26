import { measure, silences } from "../audio.ts";
import { logEvent } from "../events.ts";
import type { Range } from "../timemap.ts";
import { buildTimeMap } from "../timemap.ts";
import type { Cut, Timeline, Word } from "../timeline.ts";
import { pcm } from "../tools.ts";
import { z } from "zod";

/** What Claude hands back: runs of words to drop, quoted so a stale list cannot hit the wrong words. */
export const Takes = z.array(z.strictObject({
  from: z.string(),
  to: z.string(),
  text: z.string().describe("the exact words being removed"),
  reason: z.enum(["false-start", "repeated-take", "filler", "other"]),
  note: z.string().optional(),
}));
export type Takes = z.infer<typeof Takes>;

/** Changes a person made by hand, in order: a range to cut, or a range to keep. */
export const Edits = z.array(z.strictObject({ keep: z.boolean(), start: z.number().finite().min(0), end: z.number().finite().min(0) }).refine((e) => e.end > e.start, { message: "end must be after start" }));
export type Edits = z.infer<typeof Edits>;

const HOLD = 0.12; // room for the last sound to fade
const LEAD = 0.08; // room before the next word

export function silenceCuts(words: Word[], quiet: Range[], duration: number, minSilence: number, tail = 0.3): Range[] {
  const cuts: Range[] = [];
  for (let i = -1; i < words.length; i++) {
    const gap = { start: words[i]?.end ?? 0, end: words[i + 1]?.start ?? duration };
    // Only true quiet is cut. Sound that Whisper did not recognise stays in.
    for (const q of quiet) {
      const s = Math.max(gap.start, q.start);
      const e = Math.min(gap.end, q.end);
      if (e - s < minSilence) continue;
      const start = s === 0 ? 0 : s + (i === words.length - 1 ? tail : HOLD);
      const end = e >= duration - 0.02 ? duration : e - LEAD;
      if (end - start > 0.1) cuts.push({ start, end });
    }
  }
  return cuts;
}

export function takeCuts(words: Word[], takes: Takes, duration: number): { cut: Range; take: Takes[number] }[] {
  return takes.map((take) => {
    const a = words.findIndex((w) => w.id === take.from);
    const b = words.findIndex((w) => w.id === take.to);
    if (a < 0 || b < a) throw new Error(`take ${take.from}..${take.to} does not match the words track`);
    const text = words.slice(a, b + 1).map((w) => w.props.text).join(" ");
    if (text !== take.text) throw new Error(`take ${take.from}..${take.to} says "${text}", not "${take.text}"`);
    const before = words[a - 1];
    const after = words[b + 1];
    return {
      take,
      cut: {
        start: before ? Math.min(before.end + HOLD, words[a]!.start) : 0,
        end: after ? Math.max(after.start - LEAD, words[b]!.end) : duration,
      },
    };
  });
}

const ms = (n: number) => Math.round(n * 1000) / 1000;
const number = (cuts: Omit<Cut, "id">[]): Cut[] => cuts.map((c, i) => ({ ...c, id: `cut${String(i + 1).padStart(3, "0")}` }));

/**
 * Put hand-made changes on top of the cuts. They are ranges of source time, so
 * they survive the cutter running again. An edge that lands inside a word moves
 * to whichever side of it is nearer: a word is kept whole or removed whole.
 */
export function applyEdits(words: Word[], cuts: Omit<Cut, "id">[], edits: Edits, duration: number): Cut[] {
  let now = cuts.map((c) => ({ ...c }));
  const snap = (at: number) => {
    const w = words.find((x) => x.start < at && at < x.end);
    return ms(Math.min(duration, w ? (at - w.start < w.end - at ? w.start : w.end) : at));
  };
  const hasWord = (from: number, to: number) => words.some((w) => w.end > from + 1e-6 && w.start < to - 1e-6);
  for (const e of edits) {
    let start = snap(e.start), end = snap(e.end);
    if (end - start < 0.03) continue;
    if (e.keep) {
      now = now.flatMap((c) => {
        if (c.end <= start || c.start >= end) return [c];
        const props = { ...c.props, by: "user" as const };
        // What is left over must be long enough to see.
        return [{ ...c, props, end: start }, { ...c, props, start: end }].filter((p) => p.end - p.start >= 0.05);
      });
    } else {
      // Take in neighbours that touch, and slivers too short to be anything but a flash.
      const near = (c: Omit<Cut, "id">) => c.end >= start - 1e-6 && c.start <= end + 1e-6
        || (c.end < start && start - c.end < 0.1 && !hasWord(c.end, start)) || (c.start > end && c.start - end < 0.1 && !hasWord(end, c.start));
      const joined = now.filter(near);
      const words = hasWord(start, end);
      start = Math.min(start, ...joined.map((c) => c.start));
      end = Math.max(end, ...joined.map((c) => c.end));
      const old = joined[0]?.props;
      now = [...now.filter((c) => !joined.includes(c)), { start, end, type: "cut" as const, props: { ...(old ?? {}), reason: words ? "other" as const : old?.reason ?? "other", by: "user" as const } }].sort((a, b) => a.start - b.start);
    }
  }
  return number(now);
}

/** Any word that is partly removed. Must always be empty. */
export function clippedWords(words: Word[], cuts: Range[], duration: number, fps: number): Word[] {
  const map = buildTimeMap(duration, cuts, fps);
  const lastFrame = map.segments.at(-1)?.to ?? 0;
  // The source may end part-way through a frame; that sliver is not a cut.
  const endOf = (to: number) => (to === lastFrame && duration - to / fps < 1 / fps ? duration : to / fps);
  const removed = (w: Word) => cuts.some((c) => c.start <= w.start + 1e-6 && c.end >= w.end - 1e-6);
  return words.filter((w) => !removed(w) && !map.segments.some((s) => s.from / fps <= w.start + 1e-6 && endOf(s.to) >= w.end - 1e-6));
}

export async function cutter(dir: string, t: Timeline, params: Record<string, unknown>): Promise<Cut[]> {
  const words = t.tracks.words.items;
  if (!words.length) throw new Error("run words first");
  const minSilence = (params.minSilence as number | undefined) ?? 0.5;
  const quiet = silences(measure(await pcm(t.source.path)), 0.2);

  let takes = Takes.parse(params.takes ?? []);
  const chosen: { cut: Range; take: Takes[number] }[] = [];
  for (const take of takes) {
    try {
      chosen.push(...takeCuts(words, [take], t.duration));
    } catch (e) {
      logEvent(dir, "cutter", "skip-take", `${take.from}..${take.to}`, { why: (e as Error).message });
      console.warn(`skipped: ${(e as Error).message}`);
    }
  }
  const all: Omit<Cut, "id">[] = [
    ...silenceCuts(words, quiet, t.duration, minSilence, Number(params.tail ?? 0.3)).map((c) => ({ ...c, type: "cut" as const, props: { reason: "silence" as const, by: "script" as const } })),
    ...chosen.map(({ cut, take }) => ({ ...cut, type: "cut" as const, props: { reason: take.reason, by: "claude" as const, note: take.note ?? take.text } })),
  ].sort((a, b) => a.start - b.start);

  const merged: Omit<Cut, "id">[] = [];
  for (const c of all) {
    const last = merged.at(-1);
    if (last && c.start <= last.end + 1e-6) {
      last.end = Math.max(last.end, c.end);
      if (c.props.by === "claude") last.props = c.props;
    } else merged.push({ ...c });
  }
  const cuts = applyEdits(words, merged.map((c) => ({ ...c, start: ms(c.start), end: Math.min(t.duration, ms(c.end)) })), Edits.parse(params.edits ?? []), t.duration);
  const clipped = clippedWords(words, cuts, t.duration, t.fps);
  if (clipped.length) throw new Error(`refusing cuts that clip words: ${clipped.map((w) => `${w.id} "${w.props.text}"`).join(", ")}`);
  for (const c of cuts) logEvent(dir, "cutter", "cut", c.id, { start: c.start, end: c.end, reason: c.props.reason, by: c.props.by });
  return cuts;
}
