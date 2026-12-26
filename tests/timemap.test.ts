import { describe, expect, it } from "vitest";
import { cutAudio } from "../src/render.ts";
import { buildTimeMap, mapRange, outputToSource, sourceToOutput } from "../src/timemap.ts";

describe("time mapping", () => {
  it("changes nothing without cuts", () => {
    const m = buildTimeMap(10, [], 30);
    expect(m.duration).toBeCloseTo(10);
    expect(sourceToOutput(m, 4.321)).toBeCloseTo(4.321);
  });
  it("shifts everything after a cut by its length", () => {
    const m = buildTimeMap(10, [{ start: 2, end: 5 }], 30);
    expect(m.duration).toBeCloseTo(7);
    expect(sourceToOutput(m, 1)).toBeCloseTo(1);
    expect(sourceToOutput(m, 3)).toBeNull();
    expect(sourceToOutput(m, 6.5)).toBeCloseTo(3.5);
  });
  it("handles cuts at both ends", () => {
    const m = buildTimeMap(10, [{ start: 0, end: 1 }, { start: 9, end: 10 }], 30);
    expect(m.duration).toBeCloseTo(8);
    expect(sourceToOutput(m, 1)).toBeCloseTo(0);
    expect(sourceToOutput(m, 0.5)).toBeNull();
  });
  it("accepts unsorted, overlapping and out-of-range cuts", () => {
    const m = buildTimeMap(10, [{ start: 6, end: 12 }, { start: 2, end: 4 }, { start: 3, end: 5 }], 30);
    expect(m.segments.map((s) => [s.from, s.to])).toEqual([[0, 60], [150, 180]]);
  });
  it("snaps outwards so kept sound is never shaved", () => {
    const m = buildTimeMap(10, [{ start: 2.01, end: 4.99 }], 30);
    expect(m.segments[0]!.to / 30).toBeGreaterThanOrEqual(2.01);
    expect(m.segments[1]!.from / 30).toBeLessThanOrEqual(4.99);
  });
  it("drops a cut shorter than a frame without repeating a frame", () => {
    const m = buildTimeMap(2, [{ start: 1.001, end: 1.02 }], 30);
    expect(m.segments).toHaveLength(1);
    expect(m.frames).toBe(60);
  });
  it("splits a range around a cut, and drops one inside it", () => {
    const m = buildTimeMap(10, [{ start: 2, end: 5 }], 30);
    const joined = mapRange(m, { start: 1, end: 6 });
    expect(joined).toHaveLength(1);
    expect(joined[0]!.start).toBeCloseTo(1);
    expect(joined[0]!.end).toBeCloseTo(3);
    expect(mapRange(m, { start: 3, end: 4 })).toEqual([]);
  });
  it("round-trips, stays in order and lands on whole frames for random edits", () => {
    let seed = 42;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let n = 0; n < 200; n++) {
      const cuts = Array.from({ length: 1 + Math.floor(rnd() * 12) }, () => { const s = rnd() * 58; return { start: s, end: s + rnd() * 4 }; });
      const m = buildTimeMap(60, cuts, 30);
      let last = -1;
      for (let t = 0; t < 60; t += 0.137) {
        const o = sourceToOutput(m, t);
        if (o === null) { expect(cuts.some((c) => t >= c.start && t <= c.end)).toBe(true); continue; }
        expect(o).toBeGreaterThanOrEqual(last - 1e-6);
        last = o;
        const inside = m.segments.some((s) => t > s.from / 30 + 1e-4 && t < s.to / 30 - 1e-4);
        if (inside) expect(outputToSource(m, o)).toBeCloseTo(t, 5);
      }
      expect(m.segments.reduce((a, s) => a + s.to - s.from, 0)).toBe(m.frames);
    }
  });
  it("cuts sound at exactly the mapped position", () => {
    const m = buildTimeMap(3, [{ start: 0.5, end: 2 }], 30);
    const pcm = new Int16Array(3 * 48000 * 2);
    pcm[2.5 * 48000 * 2] = 9000;
    const out = cutAudio(pcm, m);
    expect(out.length).toBe(m.frames * 1600 * 2);
    expect(out.indexOf(9000) / 2 / 48000).toBeCloseTo(sourceToOutput(m, 2.5)!, 5);
  });
});
