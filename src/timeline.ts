import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { buildTimeMap, type TimeMap } from "./timemap.ts";
import { logEvent } from "./events.ts";
import { replaceFile } from "./tools.ts";
import { Look, TONES } from "./look.ts";

export const WORKERS = ["words", "voice", "cutter", "broll", "colour", "captions", "graphics", "music", "checker"] as const;
export type Worker = (typeof WORKERS)[number];

/** Which tracks each worker reads. A change upstream makes everything downstream stale. */
export const DEPENDS_ON: Record<Worker, Worker[]> = {
  words: [],
  voice: [],
  cutter: ["words"],
  broll: ["words", "cutter"],
  colour: [],
  captions: ["words", "cutter"],
  graphics: ["words", "cutter"],
  music: ["words", "cutter", "voice"],
  checker: ["words", "voice", "cutter", "broll", "colour", "captions", "graphics", "music"],
};

const time = z.number().finite().nonnegative();
const base = { id: z.string().min(1), start: time, end: time };
const ordered = <T extends { start: number; end: number }>(i: T) => i.end >= i.start;
const orderedMsg = { message: "end must not be before start" };

export const WordItem = z.strictObject({
  ...base,
  type: z.literal("word"),
  props: z.strictObject({ text: z.string().min(1), lang: z.string(), confidence: z.number().min(0).max(1) }),
}).refine(ordered, orderedMsg);

export const VoiceItem = z.strictObject({
  ...base,
  type: z.literal("voice"),
  props: z.strictObject({ file: z.string().min(1), lufs: z.number(), noiseFloorDb: z.number() }),
}).refine(ordered, orderedMsg);

export const CutItem = z.strictObject({
  ...base,
  type: z.literal("cut"),
  props: z.strictObject({
    reason: z.enum(["silence", "false-start", "repeated-take", "filler", "other"]),
    by: z.enum(["script", "claude", "user"]),
    note: z.string().optional(),
  }),
}).refine(ordered, orderedMsg);

export const CaptionItem = z.strictObject({
  ...base,
  type: z.literal("caption"),
  props: z.strictObject({
    words: z.array(z.strictObject({ id: z.string(), text: z.string().min(1), start: time, end: time })).min(1).max(4),
    key: z.number().int().nonnegative(),
    dir: z.enum(["ltr", "rtl"]),
  }).refine((p) => p.key < p.words.length, { message: "key must point at one of the words" }),
}).refine(ordered, orderedMsg);

const place = {
  /** Centre and width on the 1080x1920 canvas. */
  x: z.number(), y: z.number(), w: z.number().positive(),
  rotate: z.number().min(-45).max(45).default(0),
  layer: z.number().int().min(0).max(9).default(1),
  /** Seconds after the anchor word, for things that arrive one by one. */
  delay: z.number().min(0).default(0),
  enter: z.enum(["pop", "rise", "drop", "left", "right", "fade"]).default("pop"),
};

const share = z.number().min(0).max(1);
const MediaProps = z.strictObject({
  ...place,
  /** Path inside assets/. */
  file: z.string().min(1).refine((f) => !/^([a-z]:|[\\/])|\.\./i.test(f), { message: "file must stay inside assets/" }),
  /** Seconds into a clip where it starts. */
  from: z.number().min(0).default(0),
  shape: z.enum(["torn", "circle", "full", "half", "phone", "window", "plain"]).default("torn"),
  /** Height divided by width of the picture. "full" and "half" have their own; a phone or browser window is drawn around it. */
  ratio: z.number().positive().default(0.75),
  /** Part of the picture to show: centre (0-1) and zoom. */
  crop: z.strictObject({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), zoom: z.number().min(1) }).default({ x: 0.5, y: 0.5, zoom: 1 }),
  move: z.enum(["none", "zoom-in", "zoom-out", "spin"]).default("none"),
  /** Go closer to one point of a screenshot, `delay` seconds after it arrives. */
  focus: z.strictObject({ x: share, y: share, zoom: z.number().min(1).max(5), delay: z.number().min(0).default(0.8) }).optional(),
  /** Outline a part of a screenshot: left, top, width and height as shares of the picture. */
  mark: z.strictObject({ x: share, y: share, w: share, h: share, delay: z.number().min(0).default(1.2) }).optional(),
}).refine((p) => !p.focus || p.move === "none", { message: "use focus or move, not both" });
export const BrollItem = z.strictObject({ ...base, type: z.enum(["image", "clip"]), props: MediaProps }).refine(ordered, orderedMsg);

export const GraphicItem = z.discriminatedUnion("type", [
  /** Words between *stars* take the accent colour. */
  z.strictObject({ ...base, type: z.literal("title"), props: z.strictObject({ ...place, text: z.string().min(1), size: z.number().min(24).max(400) }) }),
  z.strictObject({ ...base, type: z.literal("label"), props: z.strictObject({ ...place, text: z.string().min(1), size: z.number().min(24).max(120) }) }),
  z.strictObject({ ...base, type: z.literal("count"), props: z.strictObject({ ...place, from: z.number(), to: z.number(), prefix: z.string().default(""), suffix: z.string().default(""), size: z.number().min(24).max(500), seconds: z.number().positive().default(0.8) }) }),
  /** How the speaker is shown: filling the frame, as a torn print, small in a circle, in the lower half, or cut out of a green screen. */
  z.strictObject({ ...base, type: z.literal("speaker"), props: z.strictObject({ layout: z.enum(["full", "card", "corner", "split", "cutout"]), focusY: z.number().min(0).max(1).default(0.35), zoom: z.number().min(1).max(3).default(1) }) }),
  /** The same cut-out repeated in a line, landing one after another. */
  z.strictObject({ ...base, type: z.literal("row"), props: z.strictObject({ ...place, file: z.string().min(1).refine((f) => !/^([a-z]:|[\\/])|\.\./i.test(f)), count: z.number().int().min(2).max(20), every: z.number().positive().default(0.1) }) }),
  /** What is behind everything: the light, dark or strong colour of the look. */
  z.strictObject({ ...base, type: z.literal("ground"), props: z.strictObject({ tone: z.enum(TONES) }) }),
  /** "Step 2 of 5". */
  z.strictObject({ ...base, type: z.literal("steps"), props: z.strictObject({ now: z.number().int().min(1), of: z.number().int().min(2).max(9), text: z.string().default(""), y: z.number().default(300) }) }),
]).refine(ordered, orderedMsg);

export const MusicItem = z.strictObject({
  ...base,
  type: z.enum(["music", "sfx"]),
  props: z.strictObject({
    file: z.string().min(1).refine((f) => !/^([a-z]:|[\\/])|\.\./i.test(f), { message: "file must stay inside assets/" }),
    /** Level in dB. Music is lowered further whenever the voice speaks. */
    gain: z.number().min(-60).max(6).default(-12),
    delay: z.number().default(0),
  }),
}).refine(ordered, orderedMsg);

const factor = z.number().min(0).max(3);
export const GradeItem = z.strictObject({
  ...base,
  type: z.literal("grade"),
  props: z.strictObject({ red: factor, green: factor, blue: factor, black: z.number().min(0).max(0.2), white: z.number().min(0.5).max(1), gamma: factor, contrast: factor, saturation: factor }),
}).refine(ordered, orderedMsg);

/** A correction the checker can send to a worker. */
export const Fix = z.union([
  /** New settings for the worker; {} simply runs it again. */
  z.strictObject({ set: z.record(z.string(), z.unknown()) }),
  /** Correct the spelling of one word. */
  z.strictObject({ word: z.string().regex(/^w\d+$/), text: z.string().min(1) }),
  /** Remove a take, in the same form as takes.json. */
  z.strictObject({ cut: z.record(z.string(), z.unknown()) }),
  /** Change or remove one planned item, such as graphics003. */
  z.strictObject({ item: z.string().regex(/^(broll|graphics|music)\d+$/), props: z.record(z.string(), z.unknown()).optional(), at: z.string().optional(), until: z.string().optional(), remove: z.literal(true).optional() }),
]);
export type Fix = z.infer<typeof Fix>;
export const FindingItem = z.strictObject({
  ...base,
  type: z.literal("finding"),
  props: z.strictObject({ worker: z.enum(WORKERS), problem: z.string(), source: z.enum(["measured", "claude"]), sent: z.boolean(), fix: Fix.nullable() }),
}).refine(ordered, orderedMsg);
export type Finding = z.infer<typeof FindingItem>;

const track = <T extends z.ZodType>(item: T) => z.strictObject({
  status: z.enum(["empty", "ready", "stale"]),
  updatedAt: z.string().nullable(),
  params: z.record(z.string(), z.unknown()),
  /** Fingerprint of each input track as it was when this worker last ran. */
  inputs: z.record(z.string(), z.string()),
  items: z.array(item),
});

export const Timeline = z.strictObject({
  version: z.literal(1),
  name: z.string().regex(/^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u),
  fps: z.number().int().positive(),
  duration: z.number().positive(),
  source: z.strictObject({
    path: z.string().min(1),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    fps: z.number().positive(),
    hdr: z.boolean(),
    /** Narration only: there is no picture, so the template fills the frame. */
    faceless: z.boolean().default(false),
    bytes: z.number().int().positive(),
    /** Horizontal and vertical centre of the 9:16 crop, 0 to 1. */
    focus: z.strictObject({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }),
  }),
  template: z.enum(["paper", "plain"]),
  tracks: z.strictObject({
    words: track(WordItem),
    voice: track(VoiceItem),
    cutter: track(CutItem),
    broll: track(BrollItem),
    colour: track(GradeItem),
    captions: track(CaptionItem),
    graphics: track(GraphicItem),
    music: track(MusicItem),
    checker: track(FindingItem),
  }),
}).superRefine((t, ctx) => {
  for (const worker of WORKERS) {
    const seen = new Set<string>();
    t.tracks[worker].items.forEach((item, i) => {
      const at = ["tracks", worker, "items", i];
      if (seen.has(item.id)) ctx.addIssue({ code: "custom", message: `duplicate id ${item.id}`, path: at });
      seen.add(item.id);
      if (item.end > t.duration + 0.05) ctx.addIssue({ code: "custom", message: `${item.id} ends after the source`, path: at });
    });
  }
  for (const worker of ["words", "cutter", "captions"] as const) {
    const items = t.tracks[worker].items;
    for (let i = 1; i < items.length; i++) {
      if (items[i]!.start < items[i - 1]!.end - 1e-6) {
        ctx.addIssue({ code: "custom", message: `${items[i]!.id} overlaps ${items[i - 1]!.id}`, path: ["tracks", worker, "items", i] });
      }
    }
  }
});

export type Timeline = z.infer<typeof Timeline>;
export type Word = z.infer<typeof WordItem>;
export type Cut = z.infer<typeof CutItem>;
export type Caption = z.infer<typeof CaptionItem>;
export type Voice = z.infer<typeof VoiceItem>;
export type Broll = z.infer<typeof BrollItem>;
export type Graphic = z.infer<typeof GraphicItem>;
export type Grade = z.infer<typeof GradeItem>;
export type Items<W extends Worker> = Timeline["tracks"][W]["items"];

export function newTimeline(name: string, source: Timeline["source"], duration: number, params: Partial<Record<Worker, Record<string, unknown>>> = {}): Timeline {
  const tracks = Object.fromEntries(
    WORKERS.map((w) => [w, { status: "empty", updatedAt: null, params: params[w] ?? {}, inputs: {}, items: [] }]),
  );
  return Timeline.parse({ version: 1, name, fps: 30, duration, source, template: "paper", tracks });
}

export const fingerprint = (items: unknown[]) => createHash("sha256").update(JSON.stringify(items)).digest("hex").slice(0, 16);

/** Recompute stale flags from what each track was built on. Mutates and returns the timeline. */
export function refreshStatus(t: Timeline): Timeline {
  // WORKERS is not in dependency order, so settle until nothing changes.
  for (let changed = true; changed; ) {
    changed = false;
    for (const w of WORKERS) {
      const tr = t.tracks[w];
      if (tr.updatedAt === null) continue;
      const stale = DEPENDS_ON[w].some((d) => {
        const dep = t.tracks[d];
        return dep.status === "stale" || (dep.updatedAt !== null && tr.inputs[d] !== fingerprint(dep.items));
      });
      const status = stale ? "stale" : "ready";
      if (tr.status !== status) {
        tr.status = status;
        changed = true;
      }
    }
  }
  return t;
}

export const timelinePath = (dir: string) => path.join(dir, "timeline.json");

export function readTimeline(dir: string): Timeline {
  const parsed = Timeline.safeParse(JSON.parse(fs.readFileSync(timelinePath(dir), "utf8")));
  if (!parsed.success) throw new Error(`timeline.json is not valid:\n${z.prettifyError(parsed.error)}`);
  return refreshStatus(parsed.data);
}

export function writeTimeline(dir: string, t: Timeline): void {
  const checked = Timeline.safeParse(refreshStatus(t));
  if (!checked.success) throw new Error(`refusing to write an invalid timeline:\n${z.prettifyError(checked.error)}`);
  const tmp = `${timelinePath(dir)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(checked.data, null, 2) + "\n");
  replaceFile(tmp, timelinePath(dir));
}

async function withLock<T>(dir: string, fn: () => T): Promise<T> {
  const lock = path.join(dir, ".timeline.lock");
  for (let tries = 0; ; tries++) {
    try {
      fs.closeSync(fs.openSync(lock, "wx"));
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      if (tries > 100) throw new Error(`timeline is locked. If nothing is running, delete ${lock}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  try {
    return fn();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

/**
 * The only way a worker saves its work. The file is read again under a lock and
 * only this worker's track is replaced, so workers can run at the same time.
 * `basis` is the timeline the worker read: if an input changed meanwhile, the
 * recorded fingerprints differ and the track is correctly marked stale.
 */
export async function writeTrack<W extends Worker>(dir: string, worker: W, basis: Timeline, items: Items<W>, params: Record<string, unknown>): Promise<Timeline> {
  return change(dir, worker, () => ({ items, params }), basis);
}

/**
 * Read, change and save one track in a single locked step, for quick edits that
 * depend on what is there now. `make` may also adjust other tracks' settings.
 */
export async function change<W extends Worker>(dir: string, worker: W, make: (t: Timeline) => { items: Items<W>; params: Record<string, unknown> }, from?: Timeline): Promise<Timeline> {
  return withLock(dir, () => {
    const t = readTimeline(dir);
    const { items, params } = make(t);
    const basis = from ?? t;
    const before = Object.fromEntries(WORKERS.map((w) => [w, t.tracks[w].status]));
    const inputs: Record<string, string> = {};
    for (const d of DEPENDS_ON[worker]) if (basis.tracks[d].updatedAt !== null) inputs[d] = fingerprint(basis.tracks[d].items);
    (t.tracks as Record<Worker, unknown>)[worker] = { status: "ready", updatedAt: new Date().toISOString(), params, inputs, items };
    writeTimeline(dir, t);
    logEvent(dir, worker, "write-track", `tracks.${worker}`, { items: items.length });
    for (const w of WORKERS) if (t.tracks[w].status === "stale" && before[w] === "ready") logEvent(dir, worker, "mark-stale", `tracks.${w}`);
    return t;
  });
}

export const timeMapOf = (t: Timeline): TimeMap => buildTimeMap(t.duration, t.tracks.cutter.items, t.fps);
