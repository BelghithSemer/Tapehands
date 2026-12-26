import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { edit, history, versionOf } from "../src/edit.ts";
import { startStudio } from "../src/studio.ts";
import { readTimeline, writeTimeline, writeTrack, type Cut } from "../src/timeline.ts";
import { work } from "../src/work.ts";
import { applyEdits } from "../src/workers/cutter.ts";
import { resolvePlan } from "../src/workers/scenes.ts";
// @ts-expect-error plain browser script, no types
import { moveEdge, paragraphs, snap, wordRange } from "../studio/editing.js";
import { cut, say, timeline } from "./helpers.ts";

// Words of 0.3 s: one 0-0.3, two 0.3-0.6 ... then a pause, then from 5 s on.
const words = [...say("one two three four", 0), ...say("five six seven", 5, 5)];
const auto = [cut(1, 1.32, 4.92)];
const spans = (cuts: Cut[]) => cuts.map((c) => [c.start, c.end]);
const apply = (...edits: { keep: boolean; start: number; end: number }[]) => applyEdits(words, auto, edits, 10);

describe("hand edits on top of the automatic cuts", () => {
  it("widens, narrows, restores and adds cuts", () => {
    expect(spans(apply({ keep: true, start: 1.32, end: 2 }))).toEqual([[2, 4.92]]);
    expect(spans(apply({ keep: true, start: 1.32, end: 4.92 }))).toEqual([]);
    expect(spans(apply({ keep: true, start: 2, end: 3 }))).toEqual([[1.32, 2], [3, 4.92]]);
    expect(spans(apply({ keep: false, start: 7, end: 8 }))).toEqual([[1.32, 4.92], [7, 8]]);
  });
  it("keeps or removes whole words, never part of one", () => {
    expect(spans(apply({ keep: false, start: 5.35, end: 5.75 }))[1]).toEqual([5.3, 5.9]);
    expect(spans(apply({ keep: false, start: 4.92, end: 5.2 }))).toEqual([[1.32, 5.3]]);
    expect(spans(apply({ keep: false, start: 4.92, end: 5.1 }))).toEqual([[1.32, 5]]);
  });
  it("leaves no flash of picture between two cuts, but keeps a short word", () => {
    expect(spans(apply({ keep: false, start: 1.2, end: 1.28 }))).toEqual([[1.2, 4.92]]);
    const brief = applyEdits([...words, { ...words[0]!, id: "w0099", start: 8, end: 8.06 }], [], [{ keep: false, start: 7.5, end: 8 }, { keep: false, start: 8.06, end: 9 }], 10);
    expect(spans(brief)).toEqual([[7.5, 8], [8.06, 9]]);
  });
  it("marks what a person changed and leaves the rest alone", () => {
    const [a, b] = apply({ keep: false, start: 7, end: 8 });
    expect([a!.props.by, b!.props.by]).toEqual(["script", "user"]);
    expect(apply()).toEqual(auto.map((c) => ({ ...c, id: "cut001" })));
  });
  it("gives the same answer one by one or all together", () => {
    const list = [{ keep: false, start: 7, end: 8 }, { keep: true, start: 1, end: 3 }, { keep: false, start: 5.35, end: 5.75 }];
    let now: Cut[] = auto;
    for (const e of list) now = applyEdits(words, now, [e], 10);
    expect(now).toEqual(apply(...list));
  });
});

describe("planned items when their word is cut", () => {
  const t = timeline(10);
  t.tracks.words.items = words;
  t.tracks.cutter.items = [cut(1, 0.3, 0.6)];
  const title = (at: string, until?: string) => ({ type: "title", at, ...(until ? { until } : {}), props: { text: "x", size: 100, x: 540, y: 600, w: 800 } });
  it("moves to the next word, or steps aside until the word is back", () => {
    expect(() => resolvePlan("graphics", t, [title("w0002:two")])).toThrow("was cut");
    expect(resolvePlan("graphics", t, [title("w0002:two", "w0004:four")], true)[0]).toMatchObject({ start: 0.6, end: 0.9 });
    expect(resolvePlan("graphics", t, [title("w0002:two", "w0003:three"), title("w0004:four")], true).map((i) => i.id)).toEqual(["graphics002"]);
  });
});

describe("the page's own arithmetic", () => {
  it("agrees with the server", () => {
    expect(snap(words, 5.35)).toBe(5.3);
    expect(moveEdge({ start: 2, end: 4 }, "start", 3)).toEqual({ keep: true, start: 2, end: 3 });
    expect(moveEdge({ start: 2, end: 4 }, "end", 5)).toEqual({ keep: false, start: 2, end: 5 });
    for (const [a, b] of [[0, 0], [1, 2], [3, 4], [6, 6], [0, 5]] as const) {
      const cuts = applyEdits(words, [], [{ keep: false, ...wordRange(words, a, b, 10, false) }], 10);
      const gone = words.filter((w) => cuts.some((c) => c.start <= w.start && c.end >= w.end)).map((w) => w.id);
      expect(gone).toEqual(words.slice(a, b + 1).map((w) => w.id));
      expect(applyEdits(words, cuts, [{ keep: true, ...wordRange(words, a, b, 10, true) }], 10).some((c) => words.some((w) => c.start < w.end && c.end > w.start))).toBe(false);
    }
  });
  it("lists every word once, with silent cuts between them", () => {
    const list = paragraphs(words, auto);
    expect(list).toHaveLength(2);
    expect(list.flat().filter((x: { word?: unknown }) => x.word)).toHaveLength(7);
    expect(list[1][0].cut.start).toBe(1.32);
  });
});

describe("editing a project", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tapehands-edit-"));
  const dir = path.join(root, "demo");
  let studio: Awaited<ReturnType<typeof startStudio>>;
  const v = () => versionOf(readTimeline(dir));
  const cuts = (edits: { keep: boolean; start: number; end: number }[]) => edit(dir, { do: "cuts", version: v(), edits });
  beforeAll(async () => { studio = await startStudio({ projects: root, port: 0 }); });
  afterAll(async () => { await studio.close(); fs.rmSync(root, { recursive: true, force: true }); });
  beforeEach(async () => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir);
    writeTimeline(dir, timeline(10));
    await writeTrack(dir, "words", readTimeline(dir), words, {});
    await writeTrack(dir, "cutter", readTimeline(dir), auto, {});
    await work(dir, "captions");
    await work(dir, "graphics", { plan: [{ type: "title", at: "w0002:two", until: "w0004:four", props: { text: "x", size: 100, x: 540, y: 600, w: 800 } }] });
  });

  it("saves a cut, updates what depends on it, and undoes and redoes it exactly", async () => {
    const before = readTimeline(dir).tracks;
    await cuts([{ keep: false, start: 5, end: 5.3 }]);
    const after = readTimeline(dir).tracks;
    expect(spans(after.cutter.items)).toEqual([[1.32, 5.3]]);
    expect([after.captions.status, after.graphics.status]).toEqual(["ready", "ready"]);
    expect(JSON.stringify(after.captions.items)).not.toContain("five");
    await edit(dir, { do: "undo", version: v() });
    const back = readTimeline(dir).tracks;
    for (const w of ["cutter", "captions", "graphics"] as const) expect(back[w].items).toEqual(before[w].items);
    expect(back.cutter.params.edits).toEqual([]);
    await edit(dir, { do: "redo", version: v() });
    expect(readTimeline(dir).tracks.cutter.items).toEqual(after.cutter.items);
  });
  it("refuses an edit made on an old picture, and one that empties the video", async () => {
    const old = v();
    await cuts([{ keep: false, start: 7, end: 8 }]);
    await expect(edit(dir, { do: "cuts", version: old, edits: [{ keep: false, start: 8, end: 9 }] })).rejects.toThrow("moment ago");
    const now = v();
    await expect(cuts([{ keep: false, start: 0, end: 10 }])).rejects.toThrow("nothing of the video");
    await expect(cuts([{ keep: true, start: 5, end: 6 }])).rejects.toThrow("Nothing to change");
    expect(v()).toBe(now);
    expect(history(dir).undo).toHaveLength(1);
  });
  it("does not undo over someone else's later change", async () => {
    await cuts([{ keep: false, start: 7, end: 8 }]);
    await writeTrack(dir, "cutter", readTimeline(dir), [cut(1, 2, 3)], {});
    await expect(edit(dir, { do: "undo", version: v() })).rejects.toThrow("something else");
    expect(spans(readTimeline(dir).tracks.cutter.items)).toEqual([[2, 3]]);
  });

  const post = (body: string, headers: Record<string, string>, url = "/api/project/demo/edit") => new Promise<number>((ok, fail) => {
    const { port } = new URL(studio.url);
    const req = http.request({ host: "127.0.0.1", port, path: url, method: "POST", headers }, (res) => { res.resume().on("end", () => ok(res.statusCode!)); });
    req.on("error", fail).end(body);
  });
  it("accepts edits from its own page only", async () => {
    const own = studio.url.replace(/\/$/, "");
    const good = { origin: own, "content-type": "application/json" };
    const body = () => JSON.stringify({ do: "cuts", version: v(), edits: [{ keep: false, start: 7, end: 8 }] });
    const before = v();
    expect(await post(body(), { "content-type": "application/json" })).toBe(403);
    expect(await post(body(), { ...good, origin: "http://evil.example" })).toBe(403);
    expect(await post(body(), { ...good, origin: "null" })).toBe(403);
    expect(await post(body(), { ...good, host: "evil.example", origin: "http://evil.example" })).toBe(403);
    expect(await post(body(), { ...good, "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" })).toBe(403);
    expect(await post(body(), { ...good, "content-type": "text/plain" })).toBe(415);
    expect(await post("{", good)).toBe(400);
    expect(await post(JSON.stringify({ do: "word", version: v(), id: "w0001", text: "  \n " }), good)).toBe(400);
    expect(await post(JSON.stringify({ do: "cuts", version: v(), edits: [{ keep: false, start: -5, end: 1e999 }] }), good)).toBe(400);
    expect(await post("x".repeat(30_000), good)).toBe(413);
    expect(await post(body(), good, "/api/project/..%2fdemo/edit")).toBe(404);
    expect(await post(body(), good, "/api/project/demo/output")).toBe(405);
    expect(v()).toBe(before);
    expect(await post(body(), good)).toBe(200);
    expect(v()).not.toBe(before);
  });
});
