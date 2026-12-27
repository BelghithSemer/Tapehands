import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { logEvent } from "./events.ts";
import { buildTimeMap } from "./timemap.ts";
import { change, fingerprint, readTimeline, type Cut, type Timeline } from "./timeline.ts";
import { respell, work, type Fixes } from "./work.ts";
import { applyEdits, clippedWords, Edits } from "./workers/cutter.ts";
import { replaceFile } from "./tools.ts";

/** What a person can do in the studio. Nothing here touches the source video. */
export const Request = z.discriminatedUnion("do", [
  z.strictObject({ do: z.literal("cuts"), version: z.string(), edits: Edits.min(1).max(20) }),
  z.strictObject({ do: z.literal("word"), version: z.string(), id: z.string().regex(/^w\d+$/), text: z.string().max(80).transform((s) => s.replace(/[\s\p{Cc}]+/gu, " ").trim()).pipe(z.string().min(1, "the word cannot be empty")) }),
  z.strictObject({ do: z.literal("undo"), version: z.string() }),
  z.strictObject({ do: z.literal("redo"), version: z.string() }),
]);
export type Request = z.infer<typeof Request>;

type CutState = { items: Cut[]; edits: Edits };
type WordState = { text: string; fix: Fixes[string] | null };
type Step = { kind: "cuts"; label: string; before: CutState; after: CutState } | { kind: "word"; label: string; id: string; before: WordState; after: WordState };
type History = { undo: Step[]; redo: Step[] };

/** The edit is refused, and nothing was changed. */
export class Refusal extends Error {}

const historyFile = (dir: string) => path.join(dir, "edits.json");
export function history(dir: string): History {
  try { return JSON.parse(fs.readFileSync(historyFile(dir), "utf8")) as History; } catch { return { undo: [], redo: [] }; }
}
function remember(dir: string, h: History): void {
  const tmp = `${historyFile(dir)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ undo: h.undo.slice(-100), redo: h.redo.slice(-100) }) + "\n");
  replaceFile(tmp, historyFile(dir));
}

/** Changes whenever the words or cuts do, so an edit made on an old picture is refused. */
export const versionOf = (t: Timeline) => fingerprint([t.tracks.words.items, t.tracks.cutter.items]);
const ranges = (cuts: Cut[]) => JSON.stringify(cuts.map((c) => [c.start, c.end]));
const current = (t: Timeline, version: string) => {
  if (versionOf(t) !== version) throw new Refusal("The edit changed a moment ago. Look at it and try again.");
};

async function setCuts(dir: string, version: string, make: (t: Timeline, now: CutState) => CutState): Promise<{ before: CutState; after: CutState }> {
  let out!: { before: CutState; after: CutState };
  await change(dir, "cutter", (t) => {
    current(t, version);
    const before = { items: t.tracks.cutter.items, edits: Edits.parse(t.tracks.cutter.params.edits ?? []) };
    const after = make(t, before);
    if (clippedWords(t.tracks.words.items, after.items, t.duration, t.fps).length) throw new Refusal("That would cut through a word.");
    const map = buildTimeMap(t.duration, after.items, t.fps);
    if (map.duration < 1 || !t.tracks.words.items.some((w) => !after.items.some((c) => c.start <= w.start + 1e-6 && c.end >= w.end - 1e-6))) throw new Refusal("That would leave nothing of the video.");
    out = { before, after };
    return { items: after.items, params: { ...t.tracks.cutter.params, edits: after.edits } };
  });
  return out;
}

async function setWord(dir: string, version: string, id: string, make: (now: WordState) => WordState): Promise<{ before: WordState; after: WordState }> {
  let out!: { before: WordState; after: WordState };
  await respell(dir, (t) => {
    current(t, version);
    const w = t.tracks.words.items.find((x) => x.id === id);
    if (!w) throw new Refusal("That word no longer exists.");
    const fixes = { ...((t.tracks.words.params.fixes ?? {}) as Fixes) };
    const before = { text: w.props.text, fix: fixes[id] ?? null };
    const after = make(before);
    if (after.fix) fixes[id] = after.fix; else delete fixes[id];
    out = { before, after };
    return fixes;
  });
  return out;
}

/** Bring everything built on the words and cuts up to date. Returns what could not follow. */
async function follow(dir: string): Promise<string[]> {
  const problems: string[] = [];
  for (const w of ["cutter", "captions", "broll", "graphics", "music"] as const) {
    if (readTimeline(dir).tracks[w].status === "stale") await work(dir, w).catch((e: Error) => problems.push(e.message));
  }
  return problems;
}

export async function edit(dir: string, r: Request): Promise<{ problems: string[] }> {
  const t = readTimeline(dir);
  if (t.tracks.words.status !== "ready" || t.tracks.cutter.status === "empty") throw new Refusal("The words and cuts are still being made.");
  if (t.tracks.cutter.status === "stale") throw new Refusal("The cuts are out of date. Ask Claude to refresh the project first.");
  const h = history(dir);
  if (r.do === "cuts") {
    const step = await setCuts(dir, r.version, (now, before) => {
      const items = applyEdits(now.tracks.words.items, before.items, r.edits, now.duration);
      if (ranges(items) === ranges(before.items)) throw new Refusal("Nothing to change there.");
      return { items, edits: [...before.edits, ...r.edits] };
    });
    const size = (c: Cut[]) => c.reduce((n, x) => n + x.end - x.start, 0);
    const by = size(step.after.items) - size(step.before.items);
    const label = Math.abs(by) < 0.02 ? "moved a cut" : `${by > 0 ? "cut" : "restored"} ${Math.abs(by).toFixed(1)} s`;
    const e = r.edits[0]!;
    logEvent(dir, "cutter", "hand-edit", "tracks.cutter", { label, start: e.start, end: e.end });
    remember(dir, { undo: [...h.undo, { kind: "cuts", label, ...step }], redo: [] });
  } else if (r.do === "word") {
    const step = await setWord(dir, r.version, r.id, (now) => {
      if (now.text === r.text) throw new Refusal("The word already says that.");
      const was = now.fix?.text === now.text ? now.fix.was : now.text;
      // Typing what Whisper heard removes the correction.
      return { text: r.text, fix: was === r.text ? null : { was, text: r.text } };
    });
    const label = `changed "${step.before.text}" to "${step.after.text}"`;
    const w = t.tracks.words.items.find((x) => x.id === r.id)!;
    logEvent(dir, "words", "hand-edit", r.id, { label, start: w.start, end: w.end });
    remember(dir, { undo: [...h.undo, { kind: "word", id: r.id, label, ...step }], redo: [] });
  } else {
    const back = r.do === "undo";
    const step = (back ? h.undo : h.redo).at(-1);
    if (!step) throw new Refusal(`Nothing to ${r.do}.`);
    const lost = () => {
      remember(dir, { undo: [], redo: [] });
      return new Refusal(`This was changed by something else since, so it cannot be ${back ? "undone" : "redone"}.`);
    };
    if (step.kind === "cuts") {
      const [is, to] = back ? [step.after, step.before] : [step.before, step.after];
      await setCuts(dir, r.version, (_, now) => { if (ranges(now.items) !== ranges(is.items)) throw lost(); return to; });
    } else {
      const [is, to] = back ? [step.after, step.before] : [step.before, step.after];
      await setWord(dir, r.version, step.id, (now) => { if (now.text !== is.text) throw lost(); return to; });
    }
    logEvent(dir, step.kind === "cuts" ? "cutter" : "words", r.do, step.kind === "cuts" ? "tracks.cutter" : step.id, { label: step.label });
    if (back) { h.undo.pop(); h.redo.push(step); } else { h.redo.pop(); h.undo.push(step); }
    remember(dir, h);
  }
  return { problems: await follow(dir) };
}
