import { createHash } from "node:crypto";

/**
 * Which parts of the last render can be used again.
 *
 * Every frame gets a key made from what is on screen and how far along its
 * animation is, never from where it sits in the edit. A stretch that only moved
 * keeps its keys, so it is copied and not drawn again.
 */
export interface Piece {
  id: string;
  /** Output seconds. */
  start: number;
  end: number;
  /** Its HTML and animation, with every position in time marked by `at()`. */
  code: string;
  /** Seconds of movement after it arrives and before it leaves. In between it stands still. */
  intro: number;
  outro: number;
  /** Never stands still: a clip, or a slow zoom. */
  moving?: boolean;
  /** Shows the speaker, so the source frame matters. */
  footage?: boolean;
}

/** Rounded down: a start written a hair after its frame would show up one frame late. */
export const early = (v: number) => Math.floor(v * 1e4 + 1e-3) / 1e4;
/** Write a position in time so that it can be left out of a key. */
export const at = (v: number) => `\u27e6${early(v)}\u27e7`;
export const plainTimes = (s: string) => s.replace(/[\u27e6\u27e7]/g, "");
const timeless = (s: string) => s.replace(/\u27e6[^\u27e7]*\u27e7/g, "");
const hash = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 16);

export const pieceKey = (p: Piece) => hash(`${p.id}|${timeless(p.code)}`);

export function frameKeys(pieces: Piece[], frames: number, fps: number, sourceFrame: (f: number) => number, everything: string): string[] {
  const list = pieces.map((p) => ({ ...p, key: pieceKey(p) }));
  const base = hash(everything);
  // Quarter frames: finer than the eye, and coarse enough that rounding never tells two equal moments apart.
  const step = (v: number) => Math.round(v * fps * 4);
  return Array.from({ length: frames }, (_, f) => {
    const now = f / fps;
    let s = base;
    for (const p of list) {
      if (now < p.start - 1e-6 || now >= p.end - 1e-6) continue;
      const [since, left] = [now - p.start, p.end - now];
      const phase = p.moving || since < p.intro + 0.05 ? `+${step(since)}` : p.outro && left < p.outro + 0.05 ? `-${step(left)}` : "";
      s += `|${p.key}${phase}${p.footage ? `#${sourceFrame(f)}` : ""}`;
    }
    return hash(s);
  });
}

export type Part = { from: number; to: number; copy: number | null };

/**
 * Split the new video into parts to copy (`copy` = first frame in the old one)
 * and parts to draw. A copy must begin on a keyframe of the old video; it can
 * end anywhere, because no frame refers to a later one.
 */
export function plan(now: string[], old: string[], keyframes: number[], worth = 110): Part[] {
  const where = new Map<string, number[]>();
  old.forEach((k, i) => { const l = where.get(k); if (l) l.push(i); else where.set(k, [i]); });
  const copies: Part[] = [];
  for (let i = 0; i < now.length; ) {
    let best = { j: -1, n: 0 };
    const found = where.get(now[i]!) ?? [];
    // Still pictures repeat the same key; the first and last few are enough to try.
    for (const j of found.length > 60 ? [...found.slice(0, 30), ...found.slice(-30)] : found) {
      let n = 0;
      while (i + n < now.length && j + n < old.length && now[i + n] === old[j + n]) n++;
      if (n > best.n) best = { j, n };
    }
    if (!best.n) { i++; continue; }
    // Stay one frame clear of a change, in case something lands between two frames.
    const first = best.j + (i === 0 && best.j === 0 ? 0 : 1);
    const last = best.j + best.n - (i + best.n === now.length && best.j + best.n === old.length ? 0 : 1);
    const key = keyframes.find((k) => k >= first);
    if (key !== undefined && last - key >= 15) copies.push({ from: i + key - best.j, to: i + last - best.j, copy: key });
    i += best.n;
  }
  // Starting the renderer takes as long as drawing about `worth` frames, so a short copy between two drawn parts is not worth it.
  let parts = fill(copies, now.length);
  for (;;) {
    const k = parts.findIndex((p, i) => p.copy !== null && p.to - p.from < worth && parts[i - 1]?.copy === null && parts[i + 1]?.copy === null);
    if (k < 0) return parts;
    parts = fill(parts.filter((p, i) => p.copy !== null && i !== k), now.length);
  }
}

function fill(copies: Part[], frames: number): Part[] {
  const out: Part[] = [];
  let at = 0;
  for (const c of copies) {
    if (c.from > at) out.push({ from: at, to: c.from, copy: null });
    out.push(c);
    at = c.to;
  }
  if (at < frames) out.push({ from: at, to: frames, copy: null });
  return out;
}
