import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { compose, placeCaptions, SPLIT_BOTTOM } from "../src/compose.ts";
import { joinFrame, joinSounds, readHooks, saveHooks } from "../src/hooks.ts";
import { paperScene } from "../src/paper.ts";
import type { Sound } from "../src/render.ts";
import { answer, boardFile, readStoryboard } from "../src/storyboard.ts";
import { startStudio } from "../src/studio.ts";
import { BrollItem, timeMapOf, writeTimeline } from "../src/timeline.ts";
import { captions } from "../src/workers/captions.ts";
import { resolvePlan } from "../src/workers/scenes.ts";
import { say, timeline } from "./helpers.ts";

const film = () => {
  const t = timeline(10);
  t.tracks.words.items = [...say("one two three.", 1), ...say("Four five six.", 3, 4), ...say("Seven eight nine.", 6, 7)];
  t.tracks.captions.items = captions(t, {});
  return t;
};
const sound = (type: Sound["type"], at: number, length = 1): Sound => ({ type, file: `${type}.wav`, gain: -10, at, length });

describe("hooks", () => {
  it("joins just before a word, and never on half a caption", () => {
    const t = film();
    expect(joinFrame(t, null)).toBe(0);
    const at = placeCaptions(t).find((c) => t.tracks.captions.items.find((x) => x.id === c.id)!.props.words[0]!.id === "w0004")!.start * 30;
    expect(joinFrame(t, "w0004")).toBe(Math.round(at) - 3);
    expect(() => joinFrame(t, "w0005")).toThrow(/does not begin a caption.*w0004:Four/);
    expect(() => joinFrame(t, "w0099")).toThrow("no word");
  });
  it("runs one song through hook and reel, and drops effects of the part left out", () => {
    const out = joinSounds([sound("music", 0, 4), sound("sfx", 1)], [sound("music", 0.5, 29.5), sound("sfx", 5), sound("sfx", 12)], 4, 10);
    expect(out).toEqual([sound("sfx", 1), { ...sound("music", 0), length: 24 }, sound("sfx", 6)]);
  });
  it("keeps the hook's own song when the reel is silent there", () => {
    expect(joinSounds([sound("music", 0, 4)], [sound("music", 2, 3)], 4, 10)).toEqual([sound("music", 0, 4)]);
    expect(joinSounds([sound("music", 0, 4)], [sound("music", 20, 5)], 4, 10)).toEqual([sound("music", 0, 4), sound("music", 14, 5)]);
  });
});

describe("composition", () => {
  it("gives the renderer a length that is a whole number of frames", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tapehands-length-"));
    try {
      const t = { ...film(), duration: 1604 / 30, template: "plain" as const };
      const { out } = await compose(dir, t);
      const length = Number(/data-composition-id="main"[^>]*data-duration="([\d.]+)"/.exec(fs.readFileSync(path.join(out, "index.html"), "utf8"))![1]);
      expect(Math.abs(length * 30 - 1604)).toBeLessThan(1e-4);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("split screen", () => {
  it("puts the speaker below, a picture above, and paper behind text on it", () => {
    const t = film();
    const props = { file: "a.png", shape: "half", x: 540, y: 466, w: 1080 };
    t.tracks.broll.items = [BrollItem.parse({ id: "broll001", start: 3, end: 6, type: "image", props })];
    t.tracks.graphics.items = resolvePlan("graphics", t, [
      { type: "speaker", at: "w0004:Four", until: "w0007:Seven", props: { layout: "split" } },
      { type: "title", at: "w0004:Four", until: "w0007:Seven", props: { x: 540, y: 400, w: 800, size: 90, text: "Hi" } },
    ]);
    const { html } = paperScene(t, timeMapOf(t), (f) => f);
    expect(html).toContain("left:0px;top:932px;width:1080px;height:988px;z-index:1");
    expect(html).toContain('style="inset:0 0 964px;z-index:0;overflow:hidden"');
    expect(html).toContain('class="strip"');
    expect(SPLIT_BOTTOM).toBeGreaterThan(932);
  });
});

describe("storyboard answers", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tapehands-board-"));
  const dir = path.join(root, "reel");
  const [a, b] = ["a".repeat(16), "b".repeat(16)];
  const scene = (look: string) => ({ look, start: 0, end: 1, source: 0, said: "hi", state: "open", note: "" });
  const states = () => readStoryboard(dir)!.scenes.map((s) => `${s.state}:${s.note}`);
  beforeEach(() => {
    fs.mkdirSync(path.join(dir, "work/storyboard"), { recursive: true });
    writeTimeline(dir, film());
    fs.writeFileSync(boardFile(dir), JSON.stringify({ made: "x", scenes: [scene(a), scene(b)] }));
    fs.writeFileSync(path.join(dir, "work/storyboard", `${a}.jpg`), "picture");
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it("approves the rest without wiping a change request", () => {
    answer(dir, { look: a, state: "change", note: "bigger" });
    answer(dir, { look: "all", state: "approved", note: "" });
    expect(states()).toEqual(["change:bigger", "approved:"]);
    answer(dir, { look: a, state: "approved", note: "" });
    expect(states()).toEqual(["approved:", "approved:"]);
    expect(() => answer(dir, { look: "c".repeat(16), state: "approved", note: "" })).toThrow("has changed");
  });
  it("takes answers from the studio page only, and serves only stills and listed openings", async () => {
    saveHooks(dir, { from: null, hooks: ["reel-b"] });
    expect(readHooks(dir).hooks).toEqual(["reel-b"]);
    const studio = await startStudio({ projects: root, port: 0 });
    try {
      const api = `${studio.url}api/project/reel`;
      const post = (body: unknown, origin = studio.url.slice(0, -1)) => fetch(`${api}/storyboard`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) });
      expect((await post({ look: a, state: "approved" }, "http://evil.example")).status).toBe(403);
      expect((await post({ look: a, state: "change", note: "  " })).status).toBe(400);
      expect((await post({ look: "../../secret", state: "approved" })).status).toBe(400);
      const ok = await post({ look: a, state: "change", note: " bigger " });
      expect(((await ok.json()) as any).project.storyboard).toMatchObject({ current: false, scenes: [{ state: "change", note: "bigger" }, { state: "open" }] });
      expect((await fetch(`${api}/still/${a}`)).status).toBe(200);
      expect((await fetch(`${api}/still/..%2f..%2ftimeline.json`)).status).toBe(404);
      expect((await fetch(`${api}/hook/reel-b`)).status).toBe(404); // listed, not rendered yet
      expect((await fetch(`${api}/hook/..%2f..%2foutput`)).status).toBe(404);
    } finally { await studio.close(); }
  });
});
