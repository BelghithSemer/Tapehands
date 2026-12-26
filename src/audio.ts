import type { Range } from "./timemap.ts";

export interface Loudness { db: Float32Array; hop: number; floor: number; speech: number; threshold: number }

const percentile = (sorted: Float32Array, p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? -90;

/** Level every 10 ms, and a speech threshold that adapts to the room. */
export function measure(samples: Int16Array, rate = 16000): Loudness {
  const step = rate / 100;
  const n = Math.max(1, Math.floor(samples.length / step));
  const db = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let j = i * step; j < (i + 1) * step; j++) sum += (samples[j]! / 32768) ** 2;
    db[i] = Math.max(-90, 10 * Math.log10(sum / step + 1e-12));
  }
  const sorted = db.slice().sort();
  const floor = percentile(sorted, 0.1);
  const speech = percentile(sorted, 0.95);
  // With hardly any pauses, "floor" is speech too: stay clearly below the voice in any case.
  const threshold = Math.min(floor + Math.max(6, 0.35 * (speech - floor)), speech - 8);
  return { db, hop: 0.01, floor, speech, threshold };
}

/** Stretches of at least `min` seconds below the speech threshold. Blips under 30 ms are ignored. */
export function silences(l: Loudness, min: number): Range[] {
  const loud = Array.from(l.db, (v) => v >= l.threshold);
  for (let i = 0; i < loud.length; ) {
    let j = i;
    while (j < loud.length && loud[j] === loud[i]) j++;
    if (loud[i] && j - i < 3) loud.fill(false, i, j);
    i = j;
  }
  const found: Range[] = [];
  for (let i = 0; i < loud.length; ) {
    let j = i;
    while (j < loud.length && loud[j] === loud[i]) j++;
    if (!loud[i]) {
      // Soft sounds such as "f" and "s" sit below the threshold. Give them back to the word.
      const soft = l.floor + Math.max(4, 0.12 * (l.speech - l.floor));
      const reach = Math.min(12, Math.floor((j - i) / 3));
      let a = i, b = j;
      if (i > 0) while (a - i < reach && l.db[a]! > soft) a++;
      if (j < loud.length) while (j - b < reach && l.db[b - 1]! > soft) b--;
      if ((b - a) * l.hop >= min) found.push({ start: a * l.hop, end: b * l.hop });
    }
    i = j;
  }
  return found;
}

/**
 * Split speech into phrases, broken at pauses, so each phrase can have its own
 * language. No phrase is longer than `max` seconds, Whisper's window is 30.
 */
export function phrases(l: Loudness, duration: number, min = 5, max = 24): Range[] {
  const quiet = silences(l, 0.1);
  const speech: Range[] = [];
  let cursor = 0;
  for (const q of quiet) {
    if (q.start > cursor) speech.push({ start: cursor, end: q.start });
    cursor = q.end;
  }
  if (cursor < duration - 0.02) speech.push({ start: cursor, end: duration });

  const out: Range[] = [];
  for (const s of speech) {
    const last = out.at(-1);
    const gap = last ? s.start - last.end : Infinity;
    if (last && s.end - last.start <= max && (gap < 0.5 || (last.end - last.start < min && gap < 4))) last.end = s.end;
    else out.push({ ...s });
  }
  // A phrase with no pause at all is split at its quietest moment.
  const split = (p: Range): Range[] => {
    if (p.end - p.start <= max) return [p];
    let at = Math.round((p.start + max / 2) / l.hop);
    for (let i = at; i < (p.start + max) / l.hop; i++) if (l.db[i]! < l.db[at]!) at = i;
    return [{ start: p.start, end: at * l.hop }, ...split({ start: at * l.hop, end: p.end })];
  };
  return out.flatMap(split);
}
