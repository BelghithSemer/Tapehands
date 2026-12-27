import fs from "node:fs";
import path from "node:path";
import { logEvent } from "./events.ts";
import { change, readTimeline, writeTrack, type Timeline, type Word, type Worker } from "./timeline.ts";
import { captions } from "./workers/captions.ts";
import { colour } from "./workers/colour.ts";
import { cutter } from "./workers/cutter.ts";
import { renameWord, resolvePlan } from "./workers/scenes.ts";
import { voice } from "./workers/voice.ts";
import { words } from "./workers/words.ts";

export const READY: Worker[] = ["words", "voice", "colour", "cutter", "captions"];

/** Run one worker. A new plan must fit the edit (`strict`); an old one follows it. */
export async function work(dir: string, worker: Worker, set: Record<string, unknown> = {}, strict = false): Promise<void> {
  const t = readTimeline(dir);
  const params = { ...t.tracks[worker].params, ...set };
  for (const [k, v] of Object.entries(params)) if (v === null) delete params[k];
  const began = Date.now();
  logEvent(dir, worker, "start", `tracks.${worker}`, set);
  try {
    if (worker === "words") await writeTrack(dir, "words", t, await words(dir, t, params), params);
    else if (worker === "voice") await writeTrack(dir, "voice", t, await voice(dir, t, params), params);
    else if (worker === "cutter") await writeTrack(dir, "cutter", t, await cutter(dir, t, params), params);
    else if (worker === "captions") await writeTrack(dir, "captions", t, captions(t, params), params);
    else if (worker === "colour") await writeTrack(dir, "colour", t, await colour(t, params), params);
    else if (worker === "broll") await writeTrack(dir, "broll", t, resolvePlan("broll", t, params.plan ?? [], !strict), params);
    else if (worker === "graphics") await writeTrack(dir, "graphics", t, resolvePlan("graphics", { ...t, tracks: { ...t.tracks, graphics: { ...t.tracks.graphics, params } } }, params.plan ?? [], !strict), params);
    else if (worker === "music") await writeTrack(dir, "music", t, resolvePlan("music", t, params.plan ?? [], !strict), params);
    else throw new Error(`${worker} arrives in a later phase`);
  } catch (e) {
    logEvent(dir, worker, "error", `tracks.${worker}`, { message: (e as Error).message });
    throw e;
  }
  console.log(`${worker.padEnd(9)} done in ${((Date.now() - began) / 1000).toFixed(1)} s`);
}

/** Put saved plans on a new recording of the same script. Returns the lists that no longer fit. */
export async function replan(dir: string): Promise<string[]> {
  const problems: string[] = [];
  for (const w of ["broll", "graphics", "music"] as const) {
    const plan = readTimeline(dir).tracks[w].params.plan as unknown[] | undefined;
    if (plan?.length) await work(dir, w).catch((e: Error) => problems.push(e.message));
  }
  return problems;
}

/** Run workers that are empty or stale, in order. */
export async function refresh(dir: string, upTo: Worker[] = READY): Promise<void> {
  const due = (w: Worker) => upTo.includes(w) && readTimeline(dir).tracks[w].status !== "ready";
  // Words, voice and colour read only the source, so they can share the wait.
  const first = await Promise.allSettled((["words", "voice", "colour"] as const).filter(due).map((w) => work(dir, w)));
  for (const r of first) if (r.status === "rejected") throw r.reason;
  for (const w of ["cutter", "captions"] as const) if (due(w)) await work(dir, w);
  // Planned layers keep their plan, so they only need placing again when something moved.
  for (const w of ["broll", "graphics", "music"] as const) if (upTo === READY && readTimeline(dir).tracks[w].status === "stale") await work(dir, w);
}

export type Fixes = Record<string, { was: string; text: string }>;
/** Correct words without listening again, and keep every plan that quotes them in step. */
export async function respell(dir: string, make: (t: Timeline) => Fixes): Promise<Timeline> {
  const planFile = path.join(dir, "plan.json");
  return change(dir, "words", (t) => {
    const old = (t.tracks.words.params.fixes ?? {}) as Fixes;
    const fixes = make(t);
    const text = (w: Word) => fixes[w.id]?.text ?? (old[w.id] && old[w.id]!.text === w.props.text ? old[w.id]!.was : w.props.text);
    let plan = fs.existsSync(planFile) ? fs.readFileSync(planFile, "utf8") : null;
    const items = t.tracks.words.items.map((w) => ({ ...w, props: { ...w.props, text: text(w) } }));
    for (const w of items) {
      const before = t.tracks.words.items.find((x) => x.id === w.id)!.props.text;
      if (before === w.props.text) continue;
      plan &&= plan.replaceAll(JSON.stringify(`${w.id}:${before}`), JSON.stringify(`${w.id}:${w.props.text}`));
      renameWord(t, w.id, w.props.text);
      t.tracks.words.items.find((x) => x.id === w.id)!.props.text = w.props.text;
    }
    if (plan) fs.writeFileSync(planFile, plan);
    return { items, params: { ...t.tracks.words.params, fixes } };
  });
}
