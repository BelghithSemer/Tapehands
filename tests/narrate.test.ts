import { describe, expect, it } from "vitest";
import { align, lay, Script, split, trimmed } from "../src/narrate.ts";
import { GraphicItem, BrollItem, timeMapOf } from "../src/timeline.ts";
import { greenShare } from "../src/workers/colour.ts";
import { grounds, needsCut, paperCss, paperScene } from "../src/paper.ts";
import { lookOf } from "../src/look.ts";
import { styleOf } from "../src/compose.ts";
import { resolvePlan } from "../src/workers/scenes.ts";
import { renderStamp } from "../src/workers/checker.ts";
import { say, timeline } from "./helpers.ts";

const film = () => { const t = timeline(10); t.tracks.words.items = say("One two three four five six"); return t; };
const plan = (items: object[]) => { const t = film(); t.tracks.graphics.items = resolvePlan("graphics", t, items as never); return t; };

describe("a written script", () => {
  it("keeps French marks with their word", () => {
    expect(split("Un : « testez » vous ?")).toEqual(["Un\u00a0:", "«\u00a0testez\u00a0»", "vous\u00a0?"]);
    expect(split("Plus de 20 %")).toEqual(["Plus", "de", "20", "%"]);
  });
  it("uses heard times, and shares the gap where something else was heard", () => {
    const heard = [{ text: "Plus", start: 1, end: 1.2 }, { text: "de", start: 1.2, end: 1.3 }, { text: "vingt", start: 1.3, end: 1.7 }, { text: "formations", start: 1.7, end: 2.4 }];
    expect(align(["Plus", "de", "20", "formations."], heard, { start: 1, end: 2.5 })).toEqual([{ start: 1, end: 1.2 }, { start: 1.2, end: 1.3 }, { start: 1.3, end: 1.7 }, { start: 1.7, end: 2.4 }]);
  });
  it("never goes backwards, even when nothing was understood", () => {
    const times = align(["galiocare.com", "vite"], [], { start: 3, end: 5 });
    expect(times[0]!.start).toBe(3);
    expect(times[1]!.end).toBeCloseTo(5);
    expect(times[0]!.end).toBe(times[1]!.start);
    expect(times[0]!.end - 3).toBeGreaterThan(1);
  });
  it("trims silence and lays lines with the pauses asked for", () => {
    const loud = new Int16Array(1000).fill(5000), quiet = new Int16Array(3000);
    quiet.set(loud, 1000);
    const cut = trimmed(quiet, 1000);
    expect(cut.length).toBe(1080);
    const { samples, lines } = lay([{ samples: loud, text: "a", pause: 0.5 }, { samples: loud, text: "b", pause: 9 }], 1000);
    expect(lines).toEqual([{ text: "a", start: 0.15, end: 1.15 }, { text: "b", start: 1.65, end: 2.65 }]);
    expect(samples.length).toBe(3250);
  });
  it("refuses a voice name that is not one", () => {
    const base = { language: "fr", lines: [{ text: "Bonjour" }] };
    expect(Script.safeParse({ ...base, voice: "kokoro:ff_siwis" }).success).toBe(true);
    expect(Script.safeParse({ ...base, voice: "windows:Zira'; Remove-Item x" }).success).toBe(false);
  });
});

describe("backgrounds, steps and looks", () => {
  it("covers the reel from the first frame to the last without a gap", () => {
    const t = plan([{ type: "ground", at: "w0001:One", until: "w0004:four", props: { tone: "dark" } }, { type: "ground", at: "w0004:four", props: { tone: "bold" } }]);
    const g = grounds(t, timeMapOf(t));
    expect(g[0]!.start).toBe(0);
    expect(g[0]!.end).toBeCloseTo(g[1]!.start);
    expect(g[1]!.end).toBeCloseTo(timeMapOf(t).duration);
  });
  it("writes text for the background it is on", () => {
    const t = plan([{ type: "ground", at: "w0001:One", props: { tone: "dark" } }, { type: "title", at: "w0002:two", props: { text: "Hi", x: 540, y: 500, w: 900, size: 90 } }, { type: "steps", at: "w0002:two", props: { now: 2, of: 5 } }]);
    t.source.faceless = true;
    const { html } = paperScene(t, timeMapOf(t), (f) => f);
    expect(html).toContain('class="item serif on-dark"');
    expect(html).toContain("2 / 5");
    expect(html.match(/<i class="on">/g)).toHaveLength(2);
  });
  it("refuses step 6 of 5, and a cut-out without a green screen", () => {
    expect(() => plan([{ type: "steps", at: "w0001:One", props: { now: 6, of: 5 } }])).toThrow(/step 6 of 5/);
    expect(() => plan([{ type: "speaker", at: "w0001:One", props: { layout: "cutout" } }])).toThrow(/green screen/);
    const t = film();
    t.tracks.colour.params.green = 0.9;
    t.tracks.graphics.items = resolvePlan("graphics", t, [{ type: "speaker", at: "w0001:One", props: { layout: "cutout" } }] as never);
    expect(needsCut(t)).toBe(true);
    expect(paperScene(t, timeMapOf(t), (f) => f).html).toContain("base-cut.webm");
  });
  it("uses the brand's colours, and refuses anything that is not a colour", () => {
    expect(paperCss(lookOf({ look: { accent: "#0a7f86" } }))).toContain("#0a7f86");
    expect(() => lookOf({ look: { accent: "red}body{" } })).toThrow();
  });
  it("counts a new look as a change to the render, but not the default one", () => {
    const t = film(), before = renderStamp(t);
    t.tracks.graphics.params.look = { bold: "#cdfb93" };
    expect(renderStamp(t)).not.toBe(before);
  });
  it("draws a phone at a phone's height and does not mix focus with move", () => {
    const props = { file: "a.jpg", shape: "phone", ratio: 2, x: 540, y: 900, w: 536 };
    const item = { id: "broll001", start: 0.3, end: 1.5, type: "image" };
    const t = film();
    t.source.faceless = true;
    t.tracks.broll.items = [BrollItem.parse({ ...item, props })];
    expect(paperScene(t, timeMapOf(t), (f) => f).html).toMatch(/width:536px;height:1036px/);
    expect(BrollItem.safeParse({ ...item, props: { ...props, move: "zoom-in", focus: { x: 0.5, y: 0.5, zoom: 2 } } }).success).toBe(false);
    expect(GraphicItem.safeParse({ id: "g1", start: 0, end: 1, type: "ground", props: { tone: "pink" } }).success).toBe(false);
  });
});

it("tells a green screen from a grey wall", () => {
  const wall = (rgb: number[]) => Uint8Array.from({ length: 300_000 }, (_, i) => rgb[i % 3]!);
  expect(greenShare(wall([40, 180, 60]))).toBe(1);
  expect(greenShare(wall([150, 150, 150]))).toBe(0);
});

describe("one page pushing the next", () => {
  const two = (look: object = { edges: "clean" }) => {
    const t = film();
    t.source.faceless = true;
    t.tracks.graphics.params.look = look;
    t.tracks.graphics.items = resolvePlan("graphics", t, [
      { type: "ground", at: "w0001:One", until: "w0004:four", props: { tone: "bold" } },
      { type: "ground", at: "w0004:four", props: { tone: "dark" } },
      { type: "title", at: "w0001:One", until: "w0004:four", props: { text: "Old", x: 540, y: 700, w: 900, size: 90 } },
      { type: "title", at: "w0004:four", props: { text: "New", x: 540, y: 700, w: 900, size: 90 } },
      { type: "title", at: "w0005:five", props: { text: "Later", x: 540, y: 900, w: 900, size: 90 } },
    ]);
    return paperScene(t, timeMapOf(t), (f) => f);
  };
  /** Every tween of `id` that moves by a whole page: [start, ease]. */
  const pushes = (script: string, id: string) => script.split("\n").filter((l) => l.includes(`"#${id}"`) && l.includes("1920")).map((l) => [/,([\d.]+)\);$/.exec(l)![1], /ease:"([^"]+)"/.exec(l)![1]]);
  it("moves each picture with its own background, at the same time and pace", () => {
    const { script } = two();
    const [page] = pushes(script, "graphics002");
    expect(page).toBeDefined();
    for (const id of ["graphics001", "graphics003", "graphics004"]) expect(pushes(script, id)).toEqual([page]);
    expect(pushes(script, "graphics005")).toEqual([]);
  });
  it("keeps the old scene until the new one has landed", () => {
    const { pieces } = two();
    const p = (id: string) => pieces.find((x) => x.id === id)!;
    expect(p("graphics003").end).toBeCloseTo(p("graphics002").start + 0.5);
    expect(p("graphics004").start).toBeCloseTo(p("graphics002").start);
  });
  it("cuts a tall picture at the bottom of its page, so it never covers the next one", () => {
    const t = film();
    t.source.faceless = true;
    t.tracks.graphics.params.look = { edges: "clean" };
    t.tracks.graphics.items = resolvePlan("graphics", t, [{ type: "ground", at: "w0001:One", until: "w0004:four", props: { tone: "bold" } }, { type: "ground", at: "w0004:four", props: { tone: "dark" } }]);
    const item = { id: "broll001", start: 0, type: "image", props: { file: "a.jpg", shape: "phone", ratio: 2, x: 540, y: 1500, w: 536 } };
    const html = (end: number) => { t.tracks.broll.items = [BrollItem.parse({ ...item, end })]; return paperScene(t, timeMapOf(t), (f) => f).html; };
    expect(html(t.tracks.words.items[3]!.start)).toContain("inset(-200px -200px 98px)");
    expect(html(t.duration)).not.toContain("inset(-200px");
  });
  it("opens on a finished picture", () => {
    const { script, pieces } = two();
    expect(pieces.find((x) => x.id === "graphics003")!.start).toBe(0);
    expect(script).not.toMatch(/fromTo\("#graphics003"/);
  });
  it("puts captions above the pictures and keeps text clear of them", () => {
    const t = film();
    t.tracks.graphics.params.look = { captions: "top" };
    expect(styleOf(t).bottom).toBe(500);
    const title = (y: number) => () => resolvePlan("graphics", t, [{ type: "title", at: "w0001:One", props: { text: "Hi", x: 540, y, w: 900, size: 90 } }]);
    expect(title(400)).toThrow(/between 516 and 1248/);
    expect(title(1190)).not.toThrow();
  });
});
