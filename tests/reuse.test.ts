import { describe, expect, it } from "vitest";
import { at, frameKeys, plan, type Piece } from "../src/reuse.ts";

const piece = (id: string, start: number, end: number, more: Partial<Piece> = {}): Piece =>
  ({ id, start, end, code: `${id} at ${at(start)}`, intro: 0.5, outro: 0.16, ...more });
const keys = (p: Piece[], frames: number, shift = 0) => frameKeys(p, frames, 30, (f) => f + shift, "look");
const every15 = (n: number) => Array.from({ length: Math.ceil(n / 15) }, (_, i) => i * 15);

/** Every new frame is covered once, and a copied frame has the same key as the one it replaces. */
function sound(parts: ReturnType<typeof plan>, now: string[], old: string[], keyframes: number[]) {
  let next = 0;
  for (const p of parts) {
    expect(p.from).toBe(next);
    expect(p.to).toBeGreaterThan(p.from);
    if (p.copy !== null) {
      expect(keyframes).toContain(p.copy);
      for (let i = p.from; i < p.to; i++) expect(now[i]).toBe(old[p.copy + i - p.from]);
    }
    next = p.to;
  }
  expect(next).toBe(now.length);
}

describe("reusing the last render", () => {
  const film = [piece("base", 0, 30, { footage: true, intro: 0, outro: 0 }), piece("title", 10, 13)];
  const old = keys(film, 900);
  const k = every15(900);

  it("copies everything when nothing changed", () => expect(plan(old, old, k)).toEqual([{ from: 0, to: 900, copy: 0 }]));
  it("draws only around a changed title", () => {
    const now = keys([film[0]!, piece("title", 10, 13, { code: "other" })], 900);
    const parts = plan(now, old, k);
    sound(parts, now, old, k);
    expect(parts.map((p) => p.copy === null)).toEqual([false, true, false]);
    expect(parts[1]!.from).toBeLessThan(300);
    expect(parts[1]!.to).toBeGreaterThanOrEqual(390);
    expect(parts[1]!.to - parts[1]!.from).toBeLessThan(130);
  });
  it("copies footage that moved because of a new cut before it", () => {
    const now = keys([piece("base", 0, 28, { footage: true, intro: 0, outro: 0 }), piece("title", 8, 11)], 840, 60);
    const parts = plan(now, old, k);
    sound(parts, now, old, k);
    expect(parts.filter((p) => p.copy === null).reduce((n, p) => n + p.to - p.from, 0)).toBeLessThan(20);
  });
  it("knows a scene again after it moved by a third of a second", () => {
    const one = keys([piece("title", 3.89, 7.33)], 300);
    const moved = keys([piece("title", 3.89 - 8 / 30, 7.33 - 8 / 30)], 300, 8);
    expect(moved.slice(110, 220)).toEqual(one.slice(118, 228));
  });
  it("tells moving frames apart and still ones alike", () => {
    const still = keys([piece("a", 0, 5)], 150);
    expect(still[2]).not.toBe(still[3]);
    expect(still[60]).toBe(still[90]);
    expect(still[148]).not.toBe(still[90]);
    const moving = keys([piece("a", 0, 5, { moving: true })], 150);
    expect(moving[60]).not.toBe(moving[90]);
  });
  it("reuses nothing after a change that touches every frame", () => {
    const now = frameKeys(film, 900, 30, (f) => f, "another look");
    expect(plan(now, old, k)).toEqual([{ from: 0, to: 900, copy: null }]);
  });
  it("does not start the renderer twice to save a short copy", () => {
    const now = keys([film[0]!, piece("title", 10, 13, { code: "x" }), piece("label", 14, 17)], 900);
    const parts = plan(now, old, k);
    sound(parts, now, old, k);
    expect(parts.filter((p) => p.copy === null)).toHaveLength(1);
  });
});
