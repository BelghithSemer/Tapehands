import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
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
    const item = SCHEMAS[worker].parse({ id: `${worker}${String(i + 1).padStart(3, "0")}`, type: p.type, start: from.start, end: until ? until.start : t.duration, props: p.props });
    const file = (item.props as { file?: string }).file;
    if (file && !fs.existsSync(path.join(ASSETS, file))) throw new Error(`${worker}: ${file} is not in ${ASSETS}`);
    if (file && worker === "music" && !hasLicence(file)) throw new Error(`music: ${file} has no licence note. Name it in a SOURCES.md beside it, saying where it came from.`);
    if (item.type === "title" || item.type === "label" || item.type === "count") {
      // Instagram covers the top 269 px, and captions start at about 1110.
      const { y, size } = item.props;
      if (y - size * 0.35 < 262 || y + size * 0.35 > 1110) throw new Error(`graphics: the ${item.type} at "${p.at}" is outside the safe area. Keep text between 269 and 1110 px from the top.`);
    }
    if (p.type === "speaker" && t.source.faceless) throw new Error("graphics: this project has no speaker to show");
    return item as z.infer<(typeof SCHEMAS)[W]>;
  });
}
