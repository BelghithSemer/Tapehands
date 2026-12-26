/** Compares the words track with the true word starts of the synthetic clip. */
import fs from "node:fs";
import path from "node:path";
import { readTimeline } from "../../src/timeline.ts";
import { ROOT } from "../../src/tools.ts";

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "").replace("50", "fifty").replace("30", "thirty");
const truth = (JSON.parse(fs.readFileSync(path.join(ROOT, "samples/synthetic.words.json"), "utf8")) as { text: string; start: number }[]).filter((w) => norm(w.text));
const found = readTimeline(path.join(ROOT, "projects/synthetic")).tracks.words.items;
const errors: number[] = [];
let at = 0;
for (const w of truth) {
  const i = found.findIndex((f, k) => k >= at && k < at + 4 && norm(f.props.text) === norm(w.text));
  if (i < 0) { console.log(`missing "${w.text}" at ${w.start.toFixed(2)} s`); continue; }
  at = i + 1;
  const e = (found[i]!.start - w.start) * 1000;
  errors.push(Math.abs(e));
  if (Math.abs(e) > 60) console.log(`${w.text}: ${e.toFixed(0)} ms at ${w.start.toFixed(2)} s`);
}
errors.sort((a, b) => a - b);
console.log(`${errors.length}/${truth.length} words matched, ${found.length} found. Start error: median ${errors[errors.length >> 1]!.toFixed(0)} ms, worst ${errors.at(-1)!.toFixed(0)} ms`);
if (errors.at(-1)! > 100 || errors.length < truth.length - 1) process.exitCode = 1;
