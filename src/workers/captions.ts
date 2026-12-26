import { mapRange } from "../timemap.ts";
import { timeMapOf, type Caption, type Timeline, type Word } from "../timeline.ts";

const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/u;
const LTR = /[A-Za-z\u00C0-\u024F]/u;

export function direction(text: string): "ltr" | "rtl" {
  // Count words, not letters: one long English term must not flip an Arabic line.
  const parts = text.split(/\s+/);
  const rtl = parts.filter((w) => RTL.test(w)).length;
  return rtl > 0 && rtl >= parts.filter((w) => LTR.test(w)).length ? "rtl" : "ltr";
}

const STOP = new Set((
  "a an the and or but if so of to in on at by for from with without as is are was were be been it its this that these those i you he she we they me my your our their his her them us do does did not no can will would just very every before after because when then than what who how have has had there here about into up out " +
  "le la les l un une des du de d et ou mais si donc que qui quoi dont où ce cet cette ces je tu il elle on nous vous ils elles me te se mon ma mes ton ta tes son sa ses notre votre leur est sont était être avoir ai as a avons avez ont ne pas plus dans sur sous avec sans pour par en au aux y très tout tous c'est " +
  "في من على إلى الى عن مع هذا هذه ذلك تلك التي الذي و أو او ثم لا ما لم لن إن ان أن كان كانت هو هي هم انا أنا انت أنت نحن كل قد يا باش اللي هاذا هاذي"
).split(" "));

const bare = (s: string) => s.toLowerCase().replace(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu, "");

/** The word worth highlighting: a number if there is one, otherwise the longest meaningful word. */
export function keyWord(words: string[]): number {
  const score = words.map((w) => (/\p{N}/u.test(w) ? 100 : STOP.has(bare(w)) ? 0 : bare(w).length));
  return score.indexOf(Math.max(...score));
}

const sentenceEnd = /[.!?؟…]["'»”)]*$/u;
const softEnd = /[,;:،؛]["'»”)]*$/u;

/** Split one unbroken run of words into groups of 2 to `max`, preferring natural breaks. */
export function group(words: Word[], max: number, maxChars: number): Word[][] {
  const n = words.length;
  const best: { cost: number; from: number }[] = [{ cost: 0, from: 0 }];
  for (let i = 1; i <= n; i++) {
    best[i] = { cost: Infinity, from: i - 1 };
    for (let size = 1; size <= Math.min(max, i); size++) {
      const part = words.slice(i - size, i);
      const chars = part.map((w) => w.props.text).join(" ").length;
      let cost = best[i - size]!.cost + 1;
      if (size === 1) cost += 6;
      if (size === 4) cost += 0.4;
      if (chars > maxChars) cost += 1 + (chars - maxChars) * 0.4;
      if (part.slice(0, -1).some((w) => softEnd.test(w.props.text))) cost += 1.5;
      if (i < n && STOP.has(bare(part.at(-1)!.props.text))) cost += 0.6;
      if (cost < best[i]!.cost) best[i] = { cost, from: i - size };
    }
  }
  const out: Word[][] = [];
  for (let i = n; i > 0; i = best[i]!.from) out.unshift(words.slice(best[i]!.from, i));
  return out;
}

export function captions(t: Timeline, params: Record<string, unknown>): Caption[] {
  const max = Math.min(4, Math.max(2, (params.maxWords as number | undefined) ?? 3));
  const maxChars = (params.maxChars as number | undefined) ?? 20;
  const keys = (params.keys as Record<string, boolean> | undefined) ?? {};
  const map = timeMapOf(t);
  const cuts = t.tracks.cutter.items;
  const kept = t.tracks.words.items.filter((w) => !cuts.some((c) => c.start <= w.start + 1e-6 && c.end >= w.end - 1e-6));

  const runs: Word[][] = [];
  for (const w of kept) {
    const prev = runs.at(-1)?.at(-1);
    const breaks = !prev || sentenceEnd.test(prev.props.text) || w.start - prev.end > 0.6 || cuts.some((c) => c.start >= prev.end - 1e-6 && c.end <= w.start + 1e-6);
    if (breaks) runs.push([w]);
    else runs.at(-1)!.push(w);
  }
  const groups = runs.flatMap((r) => group(r, max, maxChars));

  return groups.map((g, i) => {
    const first = g[0]!;
    const last = g.at(-1)!;
    const next = groups[i + 1]?.[0];
    // Stay up briefly after the last word, and close small gaps so captions do not flicker.
    let end = Math.min(last.end + 0.35, t.duration);
    if (next && next.start - last.end < 0.5) end = next.start;
    if (next) end = Math.min(end, next.start);
    const cut = cuts.find((c) => c.start >= last.end - 1e-6 && c.start < end);
    if (cut) end = Math.max(last.end, cut.start);
    if (!mapRange(map, { start: first.start, end }).length) throw new Error(`caption at ${first.start}s falls inside a cut`);
    const text = g.map((w) => w.props.text);
    const chosen = g.findIndex((w) => keys[w.id]);
    return {
      id: `cap${String(i + 1).padStart(4, "0")}`,
      start: first.start,
      end,
      type: "caption" as const,
      props: {
        words: g.map((w) => ({ id: w.id, text: w.props.text, start: w.start, end: w.end })),
        key: chosen >= 0 ? chosen : keyWord(text),
        dir: direction(text.join(" ")),
      },
    };
  });
}
