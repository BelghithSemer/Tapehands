import type { Cut, Word } from "../src/timeline.ts";
import { newTimeline } from "../src/timeline.ts";

export const word = (n: number, start: number, end: number, text: string, lang = "en"): Word =>
  ({ id: `w${String(n).padStart(4, "0")}`, start, end, type: "word", props: { text, lang, confidence: 0.9 } });
export const cut = (n: number, start: number, end: number): Cut =>
  ({ id: `cut${n}`, start, end, type: "cut", props: { reason: "silence", by: "script" } });
/** Words of 0.3 s back to back, starting at `from`. */
export const say = (text: string, from = 0, first = 1): Word[] =>
  text.split(" ").map((t, i) => word(first + i, Math.round((from + i * 0.3) * 1000) / 1000, Math.round((from + (i + 1) * 0.3) * 1000) / 1000, t));
export const timeline = (duration = 20) =>
  newTimeline("demo", { path: "x.mp4", width: 1080, height: 1920, fps: 30, hdr: false, faceless: false, bytes: 1, focus: { x: 0.5, y: 0.5 } }, duration);
