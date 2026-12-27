import { describe, expect, it } from "vitest";
import { measure, phrases, silences } from "../src/audio.ts";
import { placeCaptions } from "../src/compose.ts";
import { sourceToOutput } from "../src/timemap.ts";
import { timeMapOf } from "../src/timeline.ts";
import { captions, direction, keyWord } from "../src/workers/captions.ts";
import { gradeFilter, gradeFor } from "../src/workers/colour.ts";
import { deadAir, layoutProblems, moments, settingsFrom, stretched, type Box } from "../src/workers/checker.ts";
import type { Finding, Fix } from "../src/timeline.ts";
import { hasLicence } from "../src/assets.ts";
import { clippedWords, silenceCuts, takeCuts } from "../src/workers/cutter.ts";
import { parseWhisper, placeWords, suspicious } from "../src/workers/words.ts";
import { paperScene, shots, torn } from "../src/paper.ts";
import { renameWord, resolvePlan } from "../src/workers/scenes.ts";
import { cut, say, timeline, word } from "./helpers.ts";

describe("words", () => {
  const json = (tokens: [string, number][], language = "ar") => Buffer.from(JSON.stringify({ result: { language }, transcription: [{ tokens: tokens.map(([text, t]) => ({ text, p: 0.9, t_dtw: t, offsets: { from: 0, to: 0 } })) }] }), "latin1");
  const bytes = (s: string) => Buffer.from(s, "utf8").toString("latin1");
  it("rebuilds Arabic letters split across tokens", () => {
    const whole = bytes(" مرحبا");
    const r = parseWhisper(json([["[_BEG_]", 0], [whole.slice(0, 4), 10], [whole.slice(4), 40], [bytes("،"), 90], [bytes(" بكم"), 95]]), 2);
    expect(r.words.map((w) => w.text)).toEqual(["مرحبا،", "بكم"]);
    expect(r.words[0]!.mark).toBeCloseTo(2.4);
  });
  it("attaches French spaced punctuation, but times spoken signs", () => {
    const r = parseWhisper(json([[bytes(" Ça"), 10], [" va", 20], [" ?", 90], [" 30", 100], ["%", 140]], "fr"), 0);
    expect(r.words.map((w) => w.text)).toEqual(["Ça", "va?", "30%"]);
    expect(r.words.map((w) => w.mark)).toEqual([0.1, 0.2, 1.4]);
  });
  it("gives an opening quote to the word after it", () => {
    const r = parseWhisper(json([[" dit", 10], [bytes(" «"), 15], [" Bon", 40], [bytes("»"), 50]], "fr"), 0);
    expect(r.words.map((w) => w.text)).toEqual(["dit", "«Bon»"]);
  });
  it("joins a lone Arabic waw to its word", () => {
    const r = parseWhisper(json([[bytes(" و"), 10], [bytes(" السلام"), 40]]), 0);
    expect(r.words).toMatchObject([{ text: "والسلام", mark: 0.4 }]);
  });
  it("puts word edges on the real pause", () => {
    const raw = [0.4, 1.9].map((mark) => ({ text: "x", lang: "en", confidence: 1, mark }));
    expect(placeWords(raw, [{ start: 0.45, end: 1.5 }], { start: 0, end: 2 })).toEqual([{ start: 0, end: 0.45 }, { start: 1.5, end: 2 }]);
  });
  it("spots skipped speech and repeated words", () => {
    const quiet = [{ start: 1, end: 2 }];
    expect(suspicious([{ start: 0, end: 1 }], quiet, { start: 0, end: 3 })).toContain("speech without words");
    expect(suspicious([{ start: 0, end: 1 }, { start: 2, end: 2.9 }, ...[0, 1, 2].map((i) => ({ start: 2.9 + i * 0.02, end: 2.92 + i * 0.02 }))], quiet, { start: 0, end: 3 })).toContain("repeated");
    expect(suspicious([{ start: 0, end: 1 }, { start: 2, end: 3 }], quiet, { start: 0, end: 3 })).toBeNull();
  });
});

describe("audio", () => {
  const tone = (parts: [number, number][]) => { const out: number[] = []; for (const [sec, amp] of parts) for (let i = 0; i < sec * 16000; i++) out.push(amp * Math.sin(i * 0.2) + 20 * Math.sin(i * 1.3)); return Int16Array.from(out); };
  it("finds the pause", () => {
    const [q, ...more] = silences(measure(tone([[1, 8000], [1, 0], [1, 8000]])), 0.3);
    expect(more).toEqual([]);
    expect(q!.start).toBeCloseTo(1, 1);
    expect(q!.end).toBeCloseTo(2, 1);
  });
  it("never makes a phrase longer than Whisper's window", () => {
    const list = phrases(measure(tone([[70, 8000], [2, 0], [3, 8000]])), 75);
    expect(Math.max(...list.map((p) => p.end - p.start))).toBeLessThanOrEqual(24.001);
    expect(list.at(-1)!.end).toBeCloseTo(75, 0);
  });
});

describe("cutter", () => {
  const words = [...say("so the the plan", 1), ...say("works now", 4, 5)];
  it("cuts only true quiet, and leaves room around words", () => {
    const [c] = silenceCuts(words, [{ start: 2.2, end: 4 }], 5, 0.5).filter((x) => x.start > 1);
    expect(c!.start).toBeCloseTo(2.32);
    expect(c!.end).toBeCloseTo(3.92);
    expect(silenceCuts(words, [], 5, 0.5)).toEqual([]);
  });
  it("removes whole words, even with no pause around them", () => {
    const [r] = takeCuts(words, [{ from: "w0002", to: "w0002", text: "the", reason: "false-start" }], 5);
    expect(r!.cut).toEqual({ start: 1.3, end: 1.6 });
    expect(clippedWords(words, [r!.cut], 5, 30)).toEqual([]);
  });
  it("refuses a take whose words no longer match", () => {
    expect(() => takeCuts(words, [{ from: "w0001", to: "w0002", text: "other words", reason: "other" }], 5)).toThrow("not");
  });
  it("detects a cut inside a word", () => {
    expect(clippedWords(words, [{ start: 1.4, end: 1.5 + 0.03 }], 5, 30).map((w) => w.id)).toEqual(["w0002"]);
  });
});

describe("captions", () => {
  const build = (words: ReturnType<typeof say>, cuts = [] as ReturnType<typeof cut>[], params = {}) => {
    const t = timeline();
    t.tracks.words.items = words;
    t.tracks.cutter.items = cuts;
    t.tracks.captions.items = captions(t, params);
    return t;
  };
  it("groups 2 to 4 words and covers each word once", () => {
    const words = say("we keep every single word in the right order for the whole clip");
    const t = build(words);
    const sizes = t.tracks.captions.items.map((c) => c.props.words.length);
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(2);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(4);
    expect(t.tracks.captions.items.flatMap((c) => c.props.words.map((w) => w.id))).toEqual(words.map((w) => w.id));
  });
  it("drops removed words, never spans a cut, and stays in sync", () => {
    const t = build([...say("this is wrong", 1), ...say("this is right now", 5, 4)], [cut(1, 0.9, 4.9)]);
    const map = timeMapOf(t);
    const placed = placeCaptions(t);
    expect(t.tracks.captions.items[0]!.props.words[0]!.id).toBe("w0004");
    t.tracks.captions.items.forEach((c, i) => expect(Math.abs(placed[i]!.start - sourceToOutput(map, c.start)!)).toBeLessThan(1 / 30 + 1e-6));
  });
  it("sets direction from the main script", () => {
    expect(direction("مرحبا بكم")).toBe("rtl");
    expect(direction("bonjour à tous")).toBe("ltr");
    expect(direction("هذا هو machine")).toBe("rtl");
  });
  it("highlights numbers first, then the longest meaningful word", () => {
    expect(keyWord(["went", "up", "30%"])).toBe(2);
    expect(keyWord(["because", "of", "silence"])).toBe(2);
    expect(keyWord(["هذا", "سهل", "جدا"])).toBeGreaterThan(0);
  });
});

describe("scene plans", () => {
  const t = timeline();
  t.tracks.words.items = [...say("this is gone", 1), ...say("big planet here", 5, 4)];
  t.tracks.cutter.items = [cut(1, 0.95, 4.9)];
  const title = (at: string, until?: string) => ({ type: "title", at, ...(until && { until }), props: { x: 540, y: 300, w: 900, text: "Big *planet*", size: 100 } });
  it("places items on words, in source time", () => {
    expect(resolvePlan("graphics", t, [title("w0004:big", "w0006:here")])[0]).toMatchObject({ start: 5, end: 5.6 });
  });
  it("refuses changed words, removed words and files outside assets", () => {
    expect(() => resolvePlan("graphics", t, [title("w0004:small")])).toThrow("does not match");
    expect(() => resolvePlan("graphics", t, [title("w0002:is")])).toThrow("cut from the edit");
    expect(() => resolvePlan("broll", t, [{ type: "image", at: "w0004:big", props: { file: "../secret.png", x: 1, y: 1, w: 10 } }])).toThrow("inside assets");
  });
  it("refuses text under Instagram's buttons or the captions", () => {
    const at = (y: number) => [{ ...title("w0004:big"), props: { ...title("x").props, y } }];
    expect(() => resolvePlan("graphics", t, at(200))).toThrow("safe area");
    expect(() => resolvePlan("graphics", t, at(1300))).toThrow("safe area");
  });
  it("backs text with a paper strip only over footage", () => {
    const u = structuredClone(t);
    const html = (plan: unknown[]) => (u.tracks.graphics.items = resolvePlan("graphics", t, plan), paperScene(u, timeMapOf(u), (f) => f).html);
    expect(html([title("w0004:big")])).toContain('class="strip"');
    expect(html([title("w0004:big"), { type: "speaker", at: "w0004:big", props: { layout: "card" } }])).not.toContain('class="strip"');
  });
  it("keeps plans and takes working when a word is respelled", () => {
    const u = structuredClone(t);
    const plan = [title("w0004:big", "w0005:planet")];
    u.tracks.graphics.params = { plan };
    u.tracks.cutter.params = { takes: [{ from: "w0004", to: "w0005", text: "big planet" }] };
    renameWord(u, "w0005", "Planet");
    u.tracks.words.items[4]!.props.text = "Planet";
    expect(resolvePlan("graphics", u, u.tracks.graphics.params.plan)).toHaveLength(1);
    expect(u.tracks.cutter.params.takes).toMatchObject([{ text: "big Planet" }]);
  });
  it("animates in output time and escapes text", () => {
    const u = structuredClone(t);
    u.tracks.graphics.items = resolvePlan("graphics", t, [{ ...title("w0005:planet"), props: { ...title("x").props, text: "<b> *hi*" } }]);
    const s = paperScene(u, timeMapOf(u), (f) => f);
    expect(s.html).toContain("&lt;b&gt; <b>hi</b>");
    const at = sourceToOutput(timeMapOf(u), 5.3)! - 0.12;
    expect(s.script).toContain(`},${Math.floor(at * 1e4 + 1e-3) / 1e4});`);
  });
  it("tears paper the same way every time", () => expect(torn(400, 300, 12, 3)).toBe(torn(400, 300, 12, 3)));
});

describe("colour", () => {
  const look = { exposure: 0, warmth: 0, contrast: 0, saturation: 1 };
  const frame = (paint: (i: number) => [number, number, number]) => Uint8Array.from(Array.from({ length: 4000 }, (_, i) => paint(i)).flat());
  it("removes part of a blue cast and lifts a dark clip, within limits", () => {
    const g = gradeFor(frame((i) => { const v = 20 + (i % 110); return [v * 0.9, v, v * 1.08]; }), look);
    expect(g.red).toBeGreaterThan(1);
    expect(g.blue).toBeLessThan(1);
    expect(Math.max(g.red, g.green, g.blue)).toBeLessThanOrEqual(1.14);
    expect(g.gamma).toBeGreaterThan(1);
    expect(g.gamma).toBeLessThanOrEqual(1.35);
  });
  it("leaves a balanced clip nearly alone", () => {
    const g = gradeFor(frame((i) => { const v = 5 + (i % 246) ** 1.09 * 0.61; return [v, v, v]; }), look);
    expect([g.red, g.green, g.blue]).toEqual([1, 1, 1]);
    expect(Math.abs(g.gamma - 1)).toBeLessThan(0.12);
  });
  it("still sees a strong blue cast on a grey wall", () => {
    const g = gradeFor(frame((i) => { const v = 60 + (i % 60); return [v * 0.7, v * 0.82, v]; }), look);
    expect(g.red / g.blue).toBeGreaterThan(1.2);
  });
  it("keeps a bright, slightly warm wall as it is", () => {
    const g = gradeFor(frame((i) => { const v = i % 4 ? 215 + (i % 20) : 90 + (i % 60); return [v, v * 0.985, v * 0.965]; }), look);
    expect(g).toMatchObject({ red: 1, green: 1, blue: 1 });
    expect(g.gamma).toBeGreaterThanOrEqual(0.97);
    expect(g.white).toBeGreaterThan(0.93);
  });
  it("does not cool down skin", () => {
    const g = gradeFor(frame((i) => { const v = 120 + (i % 90); return [v, v * 0.76, v * 0.62]; }), look);
    expect([g.red, g.green, g.blue]).toEqual([1, 1, 1]);
  });
  it("does not mistake strong colours for a cast", () => {
    const g = gradeFor(frame((i) => (i % 2 ? [200, 120, 90] : [30, 110, 105])), look);
    expect([g.red, g.green, g.blue]).toEqual([1, 1, 1]);
  });
  it("writes a usable filter", () => expect(gradeFilter(gradeFor(frame(() => [100, 100, 100]), look))).not.toMatch(/NaN|undefined|Infinity/));
});

describe("speaker layouts", () => {
  it("covers every moment exactly once", () => {
    const t = timeline();
    t.tracks.words.items = [...say("one two three", 1), ...say("four five six", 5, 4)];
    t.tracks.cutter.items = [cut(1, 2, 4.9)];
    const speaker = (at: string, until: string | undefined, layout: string) => ({ type: "speaker", at, ...(until && { until }), props: { layout } });
    t.tracks.graphics.items = resolvePlan("graphics", t, [speaker("w0002:two", "w0004:four", "card"), speaker("w0005:five", undefined, "corner")]);
    const map = timeMapOf(t);
    const list = shots(t, map, 0.12);
    expect(list.map((s) => s.layout)).toEqual(["full", "card", "full", "corner"]);
    expect(list[0]!.start).toBe(0);
    list.slice(1).forEach((s, i) => expect(s.start).toBeCloseTo(list[i]!.end, 9));
    expect(list.at(-1)!.end).toBe(map.duration);
  });
});

describe("licences", () => {
  it("needs the file named in a SOURCES.md", () => {
    expect(hasLicence("sound/drift.wav", `${process.cwd()}/assets`.replaceAll("/", process.platform === "win32" ? "\\" : "/"))).toBe(true);
    expect(hasLicence("sound/unknown.mp3")).toBe(false);
  });
});

describe("checker", () => {
  const t = timeline();
  t.tracks.words.items = [...say("big planet here", 1), ...say("and more", 5, 4)];
  const props = { x: 540, y: 400, w: 900, text: "Big", size: 100 };
  const plan = [{ type: "title", at: "w0001:big", props }, { type: "title", at: "w0002:planet", props: { ...props, y: 700 } }];
  t.tracks.graphics.params = { plan };
  t.tracks.graphics.items = resolvePlan("graphics", t, plan);
  const at = (id: string, kind: Box["kind"], left: number, top: number, right: number, bottom: number, covered = false): Box => ({ id, kind, text: id, left, top, right, bottom, covered });
  const finding = (fix: Fix | null, worker: Finding["props"]["worker"] = "graphics"): Finding => ({ id: "f001", start: 0, end: 1, type: "finding", props: { worker, problem: "x", source: "claude", sent: false, fix } });

  it("accepts a clean layout", () => expect(layoutProblems([at("graphics001", "title", 200, 350, 880, 450), at("c001", "caption", 300, 1130, 780, 1220)], t, 1)).toEqual([]));
  it("shrinks text that is too wide", () => {
    const [p, ...more] = layoutProblems([at("graphics001", "title", -100, 350, 1180, 450)], t, 1);
    expect(more).toEqual([]);
    const size = (p!.fix as unknown as { props: { size: number } }).props.size;
    expect((1280 * size) / 100).toBeLessThanOrEqual(950);
  });
  it("moves a title off the caption, never the caption", () => {
    const [p] = layoutProblems([at("c001", "caption", 300, 1130, 780, 1220), at("graphics002", "title", 200, 1050, 880, 1160)], t, 1);
    expect(p!.fix).toEqual({ item: "graphics002", props: { y: 700 - 30 - 14 } });
  });
  it("moves a tall title fully clear of the caption", () => {
    const [p] = layoutProblems([at("c001", "caption", 300, 1130, 780, 1220), at("graphics002", "title", 200, 900, 880, 1240)], t, 1);
    expect(p!.fix).toEqual({ item: "graphics002", props: { y: 700 - 110 - 14 } });
  });
  it("reports hidden text and text over the speaker's circle", () => {
    expect(layoutProblems([at("graphics001", "title", 200, 350, 880, 450, true), at("speaker-0", "corner", 700, 300, 1000, 600)], t, 1).map((p) => p.problem)).toEqual([expect.stringContaining("hidden"), expect.stringContaining("overlaps the speaker")]);
  });
  it("finds dead air and stretched words", () => {
    expect(deadAir(t)[0]!.problem).toContain('before "and"');
    expect(stretched(t)).toEqual([]);
    const u = structuredClone(t);
    u.tracks.words.items[2]!.end = u.tracks.words.items[2]!.start + 2;
    expect(stretched(u)[0]!.problem).toContain('"here"');
  });
  it("routes each fix to its worker", () => {
    const c = settingsFrom(t, [finding({ item: "graphics001", props: { size: 80 } }), finding({ item: "graphics002", remove: true }), finding({ word: "w0002", text: "Planet" }, "words"), finding({ set: { minSilence: 0.4 } }, "cutter"), finding(null)]);
    expect([...c.keys()].sort()).toEqual(["cutter", "graphics", "words"]);
    expect(c.get("graphics")).toMatchObject({ plan: [{ props: { size: 80, y: 400 } }] });
    expect(c.get("graphics")!.plan).toHaveLength(1);
    expect(c.get("words")).toEqual({ fixes: { w0002: { was: "planet", text: "Planet" } } });
    expect(plan[0]!.props.size).toBe(100);
    expect(() => settingsFrom(t, [finding({ item: "graphics009", remove: true })])).toThrow("no planned item");
    expect(() => settingsFrom(t, [finding({ word: "w0002", text: "Planet" }, "graphics")])).toThrow("belongs to words");
  });
  it("looks at every layout", () => {
    const m = moments(t);
    expect(m.length).toBeGreaterThan(2);
    expect(Math.max(...m)).toBeLessThan(timeMapOf(t).duration);
  });
});
