/**
 * The one place where source time becomes output time.
 *
 * Cuts are ranges of source time to remove. What is left is snapped to whole
 * frames, always outwards, so rounding can only keep a little more than asked
 * and never shave the edge off a word. Picture and sound use the same frame
 * ranges, so they cannot drift apart.
 */
export interface Range { start: number; end: number }

export interface Segment {
  /** First source frame kept. */
  from: number;
  /** One past the last source frame kept. */
  to: number;
  /** Output frame where this segment begins. */
  out: number;
}

export interface TimeMap { fps: number; segments: Segment[]; frames: number; duration: number }

const EPS = 1e-6;

export function buildTimeMap(duration: number, cuts: Range[], fps: number): TimeMap {
  if (!(duration > 0)) throw new Error("duration must be positive");
  if (!(fps > 0)) throw new Error("fps must be positive");
  const total = Math.max(1, Math.floor(duration * fps + EPS));
  const sorted = cuts
    .map((c) => ({ start: Math.max(0, c.start), end: Math.min(duration, c.end) }))
    .filter((c) => c.end - c.start > EPS)
    .sort((a, b) => a.start - b.start);

  const segments: Segment[] = [];
  const keep = (start: number, end: number) => {
    if (end - start <= EPS) return;
    const from = Math.max(0, Math.floor(start * fps + EPS));
    const to = Math.min(total, Math.ceil(end * fps - EPS));
    if (to <= from) return;
    const last = segments.at(-1);
    // Snapping outwards can make neighbours touch: then the cut was too short to exist.
    if (last && from <= last.to) last.to = Math.max(last.to, to);
    else segments.push({ from, to, out: 0 });
  };
  let cursor = 0;
  for (const cut of sorted) {
    if (cut.start > cursor) keep(cursor, cut.start);
    cursor = Math.max(cursor, cut.end);
  }
  keep(cursor, duration);

  let out = 0;
  for (const s of segments) {
    s.out = out;
    out += s.to - s.from;
  }
  return { fps, segments, frames: out, duration: out / fps };
}

/** Output time for a source time, or null when that moment was cut. */
export function sourceToOutput(map: TimeMap, t: number): number | null {
  for (const s of map.segments) {
    const from = s.from / map.fps;
    const to = s.to / map.fps;
    if (t >= from - EPS && t <= to + EPS) return s.out / map.fps + Math.min(Math.max(t - from, 0), to - from);
  }
  return null;
}

/** Source time shown at an output time. */
export function outputToSource(map: TimeMap, t: number): number {
  for (const s of map.segments) {
    const end = (s.out + s.to - s.from) / map.fps;
    if (t < end - EPS) return s.from / map.fps + Math.max(0, t - s.out / map.fps);
  }
  const last = map.segments.at(-1);
  return last ? last.to / map.fps : 0;
}

/** The parts of a source range that survive the cuts, in output time. */
export function mapRange(map: TimeMap, range: Range): Range[] {
  const parts: Range[] = [];
  for (const s of map.segments) {
    const from = Math.max(range.start, s.from / map.fps);
    const to = Math.min(range.end, s.to / map.fps);
    if (to - from <= EPS) continue;
    const start = s.out / map.fps + from - s.from / map.fps;
    const end = start + to - from;
    const last = parts.at(-1);
    if (last && start - last.end <= EPS) last.end = end;
    else parts.push({ start, end });
  }
  return parts;
}
