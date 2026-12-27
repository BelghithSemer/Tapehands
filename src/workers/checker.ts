import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import puppeteer from "puppeteer-core";
import { z } from "zod";
import { placeCaptions, SAFE } from "../compose.ts";
import { logEvent } from "../events.ts";
import { grounds, PUSH, shots } from "../paper.ts";
import { mapRange, outputToSource, sourceToOutput } from "../timemap.ts";
import { Fix, timeMapOf, WORKERS, type Finding, type Timeline, type Worker } from "../timeline.ts";
import { ffmpeg, run, tools } from "../tools.ts";
import { verify } from "../verify.ts";

export const ROUNDS = 2;

/** Identifies what a render was made from, so an old output.mp4 is never checked against a new edit. */
export function renderStamp(t: Timeline): string {
  const tracks = WORKERS.filter((w) => w !== "checker").map((w) => [w, t.tracks[w].items, w === "captions" ? t.tracks[w].params : null]);
  const look = t.tracks.graphics.params.look;
  return createHash("sha1").update(JSON.stringify([t.template, t.source.focus, tracks, ...(look ? [look] : [])])).digest("hex");
}
export const stampFile = (dir: string) => path.join(dir, "work", "rendered.txt");

type Draft = { at: number; worker: Exclude<Worker, "checker">; problem: string; fix: Fix | null };

export interface Box { id: string; kind: "title" | "label" | "count" | "steps" | "caption" | "corner"; text: string; left: number; top: number; right: number; bottom: number; covered: boolean }

/** Problems with where things are, at one moment. */
export function layoutProblems(boxes: Box[], t: Timeline, at: number): (Draft & { key: string })[] {
  const out: (Draft & { key: string })[] = [];
  const limit = { left: SAFE.left - 6, right: SAFE.right + 6, top: SAFE.top - 8, bottom: SAFE.bottom };
  const planned = (id: string) => t.tracks.graphics.items.find((i) => i.id === id);
  for (const b of boxes) {
    const worker = b.kind === "caption" ? "captions" as const : "graphics" as const;
    if (b.kind === "corner") continue;
    const item = planned(b.id);
    const size = item && "size" in item.props ? item.props.size : null;
    const wide = b.right - b.left;
    const room = limit.right - limit.left;
    if (b.left < limit.left || b.right > limit.right) {
      let fix: Fix | null = null;
      if (item && "x" in item.props && size) {
        if (wide > room) fix = { item: b.id, props: { x: 540, size: Math.floor((size * room * 0.97) / wide) } };
        else fix = { item: b.id, props: { x: Math.round(item.props.x + (b.left < limit.left ? limit.left - b.left + 8 : limit.right - b.right - 8)) } };
      }
      out.push({ key: `side:${b.id}`, at, worker, problem: `"${b.text}" runs outside the safe area at the side (${Math.round(b.left)} to ${Math.round(b.right)}, allowed ${SAFE.left} to ${SAFE.right})`, fix });
    }
    if (b.top < limit.top || b.bottom > limit.bottom) {
      const fix = item && "y" in item.props ? { item: b.id, props: { y: Math.round(item.props.y + (b.top < limit.top ? limit.top - b.top + 6 : limit.bottom - b.bottom - 6)) } } : null;
      out.push({ key: `end:${b.id}`, at, worker, problem: `"${b.text}" is under Instagram's buttons (${Math.round(b.top)} to ${Math.round(b.bottom)}, allowed ${SAFE.top} to ${SAFE.bottom})`, fix });
    }
    if (b.covered) out.push({ key: `hidden:${b.id}`, at, worker, problem: `"${b.text}" is hidden behind something`, fix: item && "layer" in item.props ? { item: b.id, props: { layer: 9 } } : null });
  }
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const [a, b] = [boxes[i]!, boxes[j]!];
    const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    if (w <= 4 || h <= 4) continue;
    const small = Math.min((a.right - a.left) * (a.bottom - a.top), (b.right - b.left) * (b.bottom - b.top));
    if ((w * h) / small < 0.03) continue;
    // The caption keeps its place; the planned item moves.
    const mover = a.kind === "caption" || a.kind === "corner" ? b : a;
    const other = mover === a ? b : a;
    const item = planned(mover.id);
    const fix = other.kind === "caption" && item && "y" in item.props ? { item: mover.id, props: { y: Math.round(item.props.y - (mover.bottom - other.top) - 14) } } : null;
    out.push({ key: `overlap:${[a.id, b.id].filter((x) => !x.startsWith("c")).join("+")}`, at, worker: "graphics", problem: `"${mover.text}" overlaps ${other.kind === "corner" ? "the speaker" : `"${other.text}"`}`, fix });
  }
  return out;
}

const moveTo = (d: Draft): number => {
  const y = d.fix && "item" in d.fix ? d.fix.props?.y : undefined;
  return typeof y === "number" ? y : Infinity;
};

/** Open the composition that was rendered and read the position of all text through the whole edit. */
async function measureLayout(dir: string, t: Timeline): Promise<Draft[]> {
  const map = timeMapOf(t);
  const chrome = (await run(process.execPath, [tools.hyperframes(), "browser", "path"], { env: { HYPERFRAMES_NO_TELEMETRY: "1", DO_NOT_TRACK: "1" } })).stdout.toString().trim().split(/\r?\n/).at(-1)!;
  const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ["--allow-file-access-from-files", "--hide-scrollbars"] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1080, height: 1920 });
    await page.goto(pathToFileURL(path.resolve(dir, "work/render/index.html")).href, { waitUntil: "domcontentloaded" });
    for (let tries = 0; !(await page.evaluate("Boolean(window.__timelines && window.__timelines.main)")); tries++) {
      if (tries > 100) throw new Error("the composition did not load, so the layout could not be checked");
      await new Promise((r) => setTimeout(r, 200));
    }
    const kinds = Object.fromEntries(t.tracks.graphics.items.filter((i) => ["title", "label", "count", "steps"].includes(i.type)).map((i) => [i.id, i.type]));
    const corners = shots(t, map, 0.12).flatMap((s, k) => (s.layout === "corner" ? [`speaker-${k}`] : []));
    // Starts are skipped for half a second: things are meant to be off screen while they fly in.
    const begins = t.tracks.graphics.items.map((i) => [i.id, Math.max(0, sourceToOutput(map, i.start)! - 0.12) + ("delay" in i.props ? i.props.delay : 0)] as const);
    // While one page pushes the other away, everything is on its way in or out.
    const turning = grounds(t, map).filter((g) => g.start > 0);
    const seen = new Map<string, Draft>();
    for (let at = 0.1; at < map.duration - 0.05; at += 0.2) {
      if (turning.some((g) => at > g.start - 0.02 && at < g.start + PUSH + 0.02)) continue;
      const boxes = (await page.evaluate((time: number, kindOf: Record<string, string>, cornerIds: string[], settling: string[]) => {
        const g = globalThis as any;
        g.__timelines.main.time(time);
        const doc = g.document;
        const out: any[] = [];
        const read = (el: any, id: string, kind: string) => {
          const range = doc.createRange();
          range.selectNodeContents(el);
          const strip = el.querySelector?.(".strip");
          const r = kind === "corner" || kind === "label" || kind === "caption" || strip ? (strip ?? el).getBoundingClientRect() : range.getBoundingClientRect();
          // A font reserves room above and below its letters. The line itself is what is seen.
          const line = kind === "caption" || kind === "corner" || kind === "label" || strip ? r : el.getBoundingClientRect();
          const [x, y] = [(r.left + r.right) / 2, (r.top + r.bottom) / 2];
          const top = doc.elementFromPoint(x, y);
          const host = doc.getElementById(id);
          const covered = kind !== "corner" && x > 0 && x < 1080 && y > 0 && y < 1920 && !!top && !host.contains(top) && top.id !== "root" && !top.closest(".caption");
          out.push({ id, kind, text: (el.innerText ?? "").replace(/\s+/g, " ").trim(), left: r.left, top: line.top, right: r.right, bottom: line.bottom, covered });
        };
        doc.querySelectorAll(".caption").forEach((c: any) => {
          const on = time >= Number(c.dataset.start) && time < Number(c.dataset.start) + Number(c.dataset.duration);
          c.style.display = on ? "flex" : "none";
        });
        doc.querySelectorAll(".caption").forEach((c: any) => { if (c.style.display === "flex") read(c.firstElementChild, c.id, "caption"); });
        for (const id of [...Object.keys(kindOf), ...cornerIds]) {
          const el = doc.getElementById(id);
          if (!el || settling.includes(id)) continue;
          const s = g.getComputedStyle(el);
          if (s.visibility === "hidden" || Number(s.opacity) < 0.95) continue;
          read(kindOf[id] === "label" ? el.firstElementChild : el, id, kindOf[id] ?? "corner");
        }
        return out;
      }, at, kinds, corners, begins.filter(([, b]) => at >= b && at < b + 0.55).map(([id]) => id))) as Box[];
      for (const { key, ...p } of layoutProblems(boxes, t, at)) {
        // Captions change under a title, so keep the move that clears the tallest one.
        const old = seen.get(key);
        if (!old) seen.set(key, p);
        else if (moveTo(p) < moveTo(old)) seen.set(key, { ...old, fix: p.fix });
      }
    }
    // Fixes for one item are applied in order, so the largest move up goes last.
    return [...seen.values()].sort((a, b) => moveTo(b) - moveTo(a));
  } finally {
    await browser.close();
  }
}

/** Silence the viewer would sit through, in output time. */
export function deadAir(t: Timeline, limit = 1): Draft[] {
  const map = timeMapOf(t);
  const spoken = t.tracks.words.items.flatMap((w) => { const r = mapRange(map, w)[0]; return r ? [{ start: r.start, end: r.end, text: w.props.text }] : []; });
  const out: Draft[] = [];
  const setting = Number(t.tracks.cutter.params.minSilence ?? 0.5);
  const fix = setting > 0.5 ? { set: { minSilence: 0.5 } } : null;
  let last = 0;
  for (const w of spoken) {
    if (w.start - last > limit) out.push({ at: last, worker: "cutter", problem: `${(w.start - last).toFixed(1)} s without speech before "${w.text}"`, fix });
    last = Math.max(last, w.end);
  }
  if (map.duration - last > 2) out.push({ at: last, worker: "cutter", problem: `${(map.duration - last).toFixed(1)} s without speech at the end`, fix: { set: { tail: 0.3 } } });
  return out;
}

/** A single word that lasts very long often hides words Whisper skipped. Only a listener can tell. */
export function stretched(t: Timeline, limit = 1.5): Draft[] {
  const map = timeMapOf(t);
  const long = t.tracks.words.items.filter((w) => w.end - w.start > limit && sourceToOutput(map, w.start) !== null);
  if (!long.length) return [];
  const list = long.map((w) => `${sourceToOutput(map, w.start)!.toFixed(1)} s "${w.props.text}"`).join(", ");
  return [{ at: sourceToOutput(map, long[0]!.start)!, worker: "words", problem: `words may be missing from the captions; someone should listen at ${list}`, fix: null }];
}

const OWNER: Record<string, Draft["worker"]> = {
  "no clipped words": "cutter", "every spoken word captioned": "captions", "captions within 100 ms of word times": "captions",
  "captions do not overlap": "captions", "captions in the safe area": "captions", loudness: "voice",
};

/** Every stretch in which the layout stays the same, in output time. */
export function stretches(t: Timeline): [number, number][] {
  const map = timeMapOf(t);
  const edges = new Set([0, map.duration]);
  for (const s of t.source.faceless ? [] : shots(t, map, 0.12)) edges.add(s.start);
  for (const i of [...t.tracks.broll.items, ...t.tracks.graphics.items]) {
    edges.add(Math.max(0, sourceToOutput(map, i.start)! - 0.12));
    const end = mapRange(map, i).at(-1)?.end;
    if (end) edges.add(Math.min(map.duration, end));
  }
  const list = [...edges].sort((a, b) => a - b);
  return list.slice(1).map((e, i): [number, number] => [list[i]!, e]).filter(([a, b]) => b - a > 0.45);
}

/** Moments worth looking at: one in every stretch. */
export function moments(t: Timeline, most = 18): number[] {
  let spans = stretches(t);
  // Long stretches get a look every four seconds.
  spans = spans.flatMap(([a, b]) => { const n = Math.ceil((b - a) / 4); return Array.from({ length: n }, (_, k): [number, number] => [a + ((b - a) * k) / n, a + ((b - a) * (k + 1)) / n]); });
  while (spans.length > most) spans.splice(spans.reduce((s, [a, b], i) => (b - a < spans[s]![1] - spans[s]![0] ? i : s), 0), 1);
  // Late in the stretch, when everything has landed.
  return spans.map(([a, b]) => a + (b - a) * 0.65);
}

async function frames(dir: string, t: Timeline): Promise<string[]> {
  const map = timeMapOf(t);
  const out = path.join(dir, "work", "check");
  fs.mkdirSync(out, { recursive: true });
  for (const f of fs.readdirSync(out)) if (/^frames-\d+\.jpg$/.test(f)) fs.rmSync(path.join(out, f));
  const times = moments(t);
  const placed = placeCaptions(t);
  const numbers = times.map((s) => Math.min(map.frames - 1, Math.round(s * t.fps)));
  await ffmpeg(["-i", path.join(dir, "output.mp4"), "-an", "-vf", `select='${numbers.map((f) => `eq(n,${f})`).join("+")}',scale=480:-2,tile=3x1:padding=8:color=white`, "-fps_mode", "passthrough", "-q:v", "3", path.join(out, "frames-%02d.jpg")]);
  const lines: string[] = [];
  times.forEach((s, i) => {
    if (i % 3 === 0) lines.push(path.join(out, `frames-${String(i / 3 + 1).padStart(2, "0")}.jpg`));
    const c = placed.findIndex((p) => s >= p.start && s < p.end);
    lines.push(`   ${["left", "middle", "right"][i % 3]!.padEnd(6)} ${s.toFixed(1)} s  ${c < 0 ? "(no caption)" : t.tracks.captions.items[c]!.props.words.map((w) => `${w.id}:${w.text}`).join(" ")}`);
  });
  return lines;
}

/** Everything that can be measured, plus frames for Claude to look at. */
export async function check(dir: string, t: Timeline): Promise<{ findings: Finding[]; frames: string[] }> {
  if (!fs.existsSync(stampFile(dir)) || fs.readFileSync(stampFile(dir), "utf8") !== renderStamp(t)) throw new Error("output.mp4 is older than the edit. Run \"refresh\" and \"render\" first.");
  const map = timeMapOf(t);
  const [facts, layout, black, sheet] = await Promise.all([
    verify(dir),
    measureLayout(dir, t),
    run(tools.ffmpeg(), ["-hide_banner", "-nostdin", "-i", path.join(dir, "output.mp4"), "-an", "-vf", "scale=270:-2,blackdetect=d=0.1:pix_th=0.05", "-f", "null", "-"]),
    frames(dir, t),
  ]);
  const drafts: Draft[] = [
    ...facts.filter((f) => !f.ok).map((f) => ({ at: 0, worker: OWNER[f.name] ?? "cutter", problem: `${f.name}: ${f.detail}`, fix: OWNER[f.name] === "captions" ? { set: {} } : null })),
    ...layout,
    ...deadAir(t),
    ...stretched(t),
    ...[...black.stderr.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)].map((m) => ({ at: Number(m[1]), worker: "broll" as const, problem: `the picture is black from ${m[1]} to ${m[2]} s`, fix: null })),
  ];
  return { findings: drafts.map((d, i) => toFinding(d, i, t, map.duration, "measured")), frames: sheet };
}

function toFinding(d: Draft, i: number, t: Timeline, length: number, source: "measured" | "claude"): Finding {
  const start = outputToSource(timeMapOf(t), Math.min(Math.max(0, d.at), length - 0.05));
  return { id: `f${String(i + 1).padStart(3, "0")}`, start, end: Math.min(t.duration, start + 0.5), type: "finding", props: { worker: d.worker, problem: d.problem, source, sent: false, fix: d.fix } };
}

/** What Claude saw in the frames. `at` is in seconds of the finished video. */
export const Seen = z.array(z.strictObject({ at: z.number().nonnegative(), worker: z.enum(WORKERS).exclude(["checker"]), problem: z.string().min(3), fix: Fix.nullable().default(null) }));

export function addSeen(t: Timeline, seen: z.infer<typeof Seen>): Finding[] {
  const kept = t.tracks.checker.items.filter((f) => f.props.source === "measured");
  return [...kept, ...seen.map((s, i) => toFinding(s, kept.length + i, t, timeMapOf(t).duration, "claude"))];
}

/** Turn findings into the new settings of each worker. Pure, so it can be tested. */
export function settingsFrom(t: Timeline, findings: Finding[]): Map<Worker, Record<string, unknown>> {
  const out = new Map<Worker, Record<string, unknown>>();
  const change = (w: Worker) => { if (!out.has(w)) out.set(w, {}); return out.get(w)!; };
  const removed = new Map<Worker, Set<number>>();
  for (const { id, props: { worker, fix } } of findings) {
    if (!fix) continue;
    const owner = "word" in fix ? "words" : "cut" in fix ? "cutter" : "item" in fix ? /^[a-z]+/.exec(fix.item)![0] : worker;
    if (owner !== worker) throw new Error(`${id}: this fix belongs to ${owner}, not ${worker}`);
    if ("set" in fix) Object.assign(change(worker), fix.set);
    else if ("word" in fix) {
      const w = t.tracks.words.items.find((x) => x.id === fix.word);
      if (!w) throw new Error(`${id}: there is no word ${fix.word}`);
      const c = change("words");
      const fixes = (c.fixes ??= { ...(t.tracks.words.params.fixes as object | undefined) }) as Record<string, { was: string; text: string }>;
      fixes[w.id] = { was: fixes[w.id]?.text === w.props.text ? fixes[w.id]!.was : w.props.text, text: fix.text };
    } else if ("cut" in fix) {
      const c = change("cutter");
      c.takes = [...((c.takes ?? t.tracks.cutter.params.takes ?? []) as unknown[]), fix.cut];
    } else {
      const m = /^(broll|graphics|music)(\d+)$/.exec(fix.item);
      const w = m?.[1] as "broll" | "graphics" | "music" | undefined;
      const index = Number(m?.[2]) - 1;
      if (!w || !(t.tracks[w].params.plan as unknown[] | undefined)?.[index]) throw new Error(`${id}: there is no planned item ${fix.item}`);
      const c = change(w);
      const plan = (c.plan ??= structuredClone(t.tracks[w].params.plan)) as { at: string; until?: string; props: Record<string, unknown> }[];
      const target = plan[index]!;
      if (fix.remove) removed.set(w, (removed.get(w) ?? new Set()).add(index));
      if (fix.props) Object.assign(target.props, fix.props);
      if (fix.at) target.at = fix.at;
      if (fix.until) target.until = fix.until;
    }
  }
  for (const [w, gone] of removed) out.get(w)!.plan = (out.get(w)!.plan as unknown[]).filter((_, i) => !gone.has(i));
  return out;
}

export function logFindings(dir: string, findings: Finding[]): void {
  for (const f of findings) logEvent(dir, "checker", "finding", f.props.worker, { id: f.id, problem: f.props.problem, source: f.props.source, start: f.start });
}
