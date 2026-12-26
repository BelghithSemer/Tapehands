/** Builds projects/rtl: hand-written Arabic, French and mixed words, to check how captions look. */
import fs from "node:fs";
import path from "node:path";
import { newTimeline, readTimeline, writeTimeline, writeTrack, type Word } from "../../src/timeline.ts";
import { ROOT } from "../../src/tools.ts";
import { captions } from "../../src/workers/captions.ts";

const from = readTimeline(path.join(ROOT, "projects/synthetic"));
const dir = path.join(ROOT, "projects/rtl");
fs.mkdirSync(path.join(dir, "work"), { recursive: true });
fs.copyFileSync(path.join(ROOT, "projects/synthetic/work/voice.wav"), path.join(dir, "work/voice.wav"));
writeTimeline(dir, newTimeline("rtl", from.source, from.duration));
const lines: [string, string][] = [
  ["ar", "السر هو أن تقطع الصمت، قبل كل شيء."],
  ["ar", "استعمل machine learning في الفيديو؟"],
  ["fr", "C'est déjà prêt, où êtes-vous ?".replace(" ?", "?")],
  ["ar", "ربحت 30% من الوقت!"],
  ["fr", "Anticonstitutionnellement parlant"],
];
let at = 0.2;
const words: Word[] = [];
for (const [lang, line] of lines) {
  for (const text of line.split(" ")) {
    words.push({ id: `w${String(words.length + 1).padStart(4, "0")}`, start: at, end: at + 0.4, type: "word", props: { text, lang, confidence: 1 } });
    at = Math.round((at + 0.4) * 1000) / 1000;
  }
  at = Math.round((at + 0.7) * 1000) / 1000;
}
await writeTrack(dir, "words", readTimeline(dir), words, {});
await writeTrack(dir, "voice", readTimeline(dir), from.tracks.voice.items, {});
await writeTrack(dir, "cutter", readTimeline(dir), [{ id: "cut1", start: at, end: from.duration, type: "cut", props: { reason: "other", by: "script" } }], {});
const t = readTimeline(dir);
await writeTrack(dir, "captions", t, captions(t, {}), {});
for (const c of readTimeline(dir).tracks.captions.items) console.log(((c.start + c.end) / 2).toFixed(2), c.props.dir, c.props.words.map((w, i) => (i === c.props.key ? `*${w.text}*` : w.text)).join(" "));
