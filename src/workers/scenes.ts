import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { lookOf } from "../look.ts";
import { ASSETS, hasLicence } from "../assets.ts";
import { mapRange, sourceToOutput } from "../timemap.ts";
import { BrollItem, GraphicItem, MusicItem, timeMapOf, type Timeline } from "../timeline.ts";

/**
 * Claude plans B-roll, graphics and sound against words, not seconds: "w0011:You".
 * Quoting the word means a plan made for an older transcript is refused, not misplaced.
 */
export const Plan = z.array(z.strictObject({
  type: z.string(),
  at: z.string().regex(/^w\d+:.+/),
  until: z.string().regex(/^w\d+:.+/).optional(),
  props: z.record(z.string(), z.unknown()),
}));

/**
 * When a word is respelled, plans and takes that quote it must quote the new
 * spelling. Mutates the timeline's saved settings.
 */
export function renameWord(t: Timeline, id: string, text: string): void {
  const words = t.tracks.words.items;
  const old = words.find((w) => w.id === id)?.props.text;
  if (old === undefined || old === text) return;
  for (const w of ["broll", "graphics", "music"] as const) {
    for (const p of (t.tracks[w].params.plan ?? []) as { at: string; until?: string }[]) {
      if (p.at === `${id}:${old}`) p.at = `${id}:${text}`;
      if (p.until === `${id}:${old}`) p.until = `${id}:${text}`;
    }
  }
  const spoken = (from: string, to: string, change: boolean) => {
    const [a, b] = [from, to].map((x) => words.findIndex((w) => w.id === x)) as [number, number];
    return a < 0 || b < a ? null : words.slice(a, b + 1).map((w) => (change && w.id === id ? text : w.props.text)).join(" ");
  };
  for (const take of (t.tracks.cutter.params.takes ?? []) as { from: string; to: string; text: string }[]) {
    if (take.text === spoken(take.from, take.to, false)) take.text = spoken(take.from, take.to, true)!;
  }
}

/** Height by width when the plan does not say: a modern phone, a laptop window. */
const SHAPE_RATIO: Record<string, number> = { phone: 2.1, window: 0.6 };
const SCHEMAS = { broll: BrollItem, graphics: GraphicItem, music: MusicItem };

/**
 * With `follow`, an item whose word was cut later moves to the next word still in
 * the edit, or is left out if that is past its own end. It returns when the word does.
 * Without it, a plan that names a cut word is refused.
 */
export function resolvePlan<W extends keyof typeof SCHEMAS>(worker: W, t: Timeline, plan: unknown, follow = false): z.infer<(typeof SCHEMAS)[W]>[] {
  const map = timeMapOf(t);
  if (worker !== "music" && Array.isArray(plan) && plan.length && t.template !== "paper") throw new Error(`${worker} needs the paper template. Run "template <project> paper".`);
  const find = (ref: string) => {
    const id = ref.slice(0, ref.indexOf(":"));
    const w = t.tracks.words.items.find((x) => x.id === id);
    if (!w || w.props.text !== ref.slice(id.length + 1)) throw new Error(`${worker}: "${ref}" does not match the transcript (${w ? `${id} is "${w.props.text}"` : "no such word"})`);
    return w;
  };
  const kept = (w: { start: number; end: number }) => sourceToOutput(map, w.start) !== null && mapRange(map, w).length > 0;
  return Plan.parse(plan).flatMap((p, i) => {
    let from = find(p.at);
    const until = p.until ? find(p.until) : null;
    for (const [ref, w] of [[p.at, from], [p.until, until]] as const) if (w && !follow && !kept(w)) throw new Error(`${worker}: "${ref}" was cut from the edit`);
    if (!kept(from)) {
      const next = t.tracks.words.items.find((w) => w.start > from.start && kept(w));
      if (!next || p.type === "sfx" || (until && next.start >= until.start)) return [];
      from = next;
    }
    const item = SCHEMAS[worker].parse({ id: `${worker}${String(i + 1).padStart(3, "0")}`, type: p.type, start: from.start, end: until ? until.start : t.duration, props: { ...(SHAPE_RATIO[String(p.props.shape)] ? { ratio: SHAPE_RATIO[String(p.props.shape)] } : {}), ...p.props } });
    const file = (item.props as { file?: string }).file;
    if (file && !fs.existsSync(path.join(ASSETS, file))) throw new Error(`${worker}: ${file} is not in ${ASSETS}`);
    if (file && worker === "music" && !hasLicence(file)) throw new Error(`music: ${file} has no licence note. Name it in a SOURCES.md beside it, saying where it came from.`);
    if (p.type === "speaker" && item.type === "speaker" && item.props.layout === "cutout" && Number(t.tracks.colour.params.green ?? 0) < 0.5) throw new Error("graphics: a cut-out speaker needs a clip filmed in front of a green screen. Run \"run <project> colour\" once if this one was.");
    if (item.type === "steps" && item.props.now > item.props.of) throw new Error(`graphics: step ${item.props.now} of ${item.props.of} at "${p.at}" cannot be`);
    if (item.type === "title" || item.type === "label" || item.type === "count") {
      // Instagram covers the top 269 px, and captions take a band of their own.
      const { y, size } = item.props;
      const [low, high] = lookOf(t.tracks.graphics.params).captions === "top" ? [516, 1248] : [262, 1110];
      if (y - size * 0.35 < low || y + size * 0.35 > high) throw new Error(`graphics: the ${item.type} at "${p.at}" is outside the safe area. Keep text between ${Math.max(269, low)} and ${high} px from the top.`);
    }
    if (p.type === "speaker" && t.source.faceless) throw new Error("graphics: this project has no speaker to show");
    return item as z.infer<(typeof SCHEMAS)[W]>;
  });
}
