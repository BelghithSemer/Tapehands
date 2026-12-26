import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readTimeline, Timeline, writeTimeline, writeTrack } from "../src/timeline.ts";
import { cut, say, timeline, word } from "./helpers.ts";

const withWords = (...words: ReturnType<typeof word>[]) => { const t = timeline(); t.tracks.words.items = words; return t; };
const problem = (t: unknown) => Timeline.safeParse(t).error?.issues.map((i) => i.message).join("; ") ?? "";

describe("timeline validation", () => {
  it("accepts a new timeline with one track per worker", () => {
    expect(Object.keys(Timeline.parse(timeline()).tracks)).toHaveLength(9);
  });
  it("rejects an item that ends before it starts", () => expect(problem(withWords(word(1, 2, 1, "a")))).toContain("end must not be before start"));
  it("rejects duplicate ids", () => expect(problem(withWords(word(1, 0, 1, "a"), word(1, 1, 2, "b")))).toContain("duplicate id"));
  it("rejects overlapping words", () => expect(problem(withWords(word(1, 0, 1, "a"), word(2, 0.5, 2, "b")))).toContain("overlaps"));
  it("rejects items past the end of the source", () => expect(problem(withWords(word(1, 19, 25, "a")))).toContain("ends after the source"));
  it("rejects unknown fields, wrong item types and missing tracks", () => {
    expect(problem({ ...timeline(), extra: 1 })).not.toBe("");
    expect(problem(withWords({ ...word(1, 0, 1, "a"), type: "cut" } as never))).not.toBe("");
    const t = timeline() as any;
    delete t.tracks.music;
    expect(problem(t)).not.toBe("");
  });
  it("rejects a highlight that points at no word", () => {
    const t = timeline();
    t.tracks.captions.items = [{ id: "c", start: 0, end: 1, type: "caption", props: { words: [{ id: "w", text: "a", start: 0, end: 1 }], key: 1, dir: "ltr" } }];
    expect(problem(t)).toContain("key must point");
  });
});

describe("workers and stale tracks", () => {
  let dir = "";
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "tapehands-")); writeTimeline(dir, timeline()); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const status = (w: "words" | "cutter" | "captions" | "voice") => readTimeline(dir).tracks[w].status;
  const save = (w: "words" | "cutter" | "captions", items: any[]) => writeTrack(dir, w, readTimeline(dir), items, {});

  it("marks dependants stale only when the input really changed", async () => {
    await save("words", say("one two three"));
    await save("cutter", [cut(1, 5, 6)]);
    await save("captions", []);
    await save("words", say("one two three"));
    expect(status("captions")).toBe("ready");
    await save("words", say("one two four"));
    expect([status("words"), status("cutter"), status("captions"), status("voice")]).toEqual(["ready", "stale", "stale", "empty"]);
    await save("cutter", [cut(1, 5, 6)]);
    expect(status("captions")).toBe("stale");
    await save("captions", []);
    expect(status("captions")).toBe("ready");
  });
  it("notices a hand edit of timeline.json", async () => {
    await save("words", say("one two"));
    await save("cutter", []);
    const t = JSON.parse(fs.readFileSync(path.join(dir, "timeline.json"), "utf8"));
    t.tracks.words.items[0].props.text = "won";
    fs.writeFileSync(path.join(dir, "timeline.json"), JSON.stringify(t));
    expect(status("cutter")).toBe("stale");
  });
  it("keeps both results when two workers finish together", async () => {
    const basis = readTimeline(dir);
    await Promise.all([
      writeTrack(dir, "words", basis, say("hello there"), {}),
      writeTrack(dir, "voice", basis, [{ id: "voice", start: 0, end: 20, type: "voice", props: { file: "v.wav", lufs: -14, noiseFloorDb: -60 } }], {}),
    ]);
    expect([status("words"), status("voice")]).toEqual(["ready", "ready"]);
  });
  it("flags work built on an input that changed while it ran", async () => {
    await save("words", say("one two"));
    const basis = readTimeline(dir);
    await save("words", say("one three"));
    await writeTrack(dir, "cutter", basis, [], {});
    expect(status("cutter")).toBe("stale");
  });
  it("logs every write and refuses invalid tracks", async () => {
    await save("words", say("one"));
    const lines = fs.readFileSync(path.join(dir, "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines[0]).toMatchObject({ worker: "words", action: "write-track", target: "tracks.words" });
    await expect(save("words", [word(1, 3, 1, "bad")])).rejects.toThrow("invalid");
    expect(readTimeline(dir).tracks.words.items[0]!.props.text).toBe("one");
  });
});
