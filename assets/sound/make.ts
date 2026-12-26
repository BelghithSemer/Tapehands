/** Makes the original sounds in this folder. No samples are used, so there is nothing to license. */
import fs from "node:fs";
import path from "node:path";
import { wav } from "../../src/tools.ts";

const RATE = 48000;
let seed = 5;
const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
function save(name: string, seconds: number, at: (t: number) => number): void {
  const out = new Int16Array(Math.round(seconds * RATE));
  for (let i = 0; i < out.length; i++) out[i] = Math.max(-1, Math.min(1, at(i / RATE))) * 30000;
  fs.writeFileSync(path.join(import.meta.dirname, name), wav(out, RATE));
}
let low = 0;
// Paper swish: noise through a filter that opens and closes.
save("swish.wav", 0.35, (t) => { const e = Math.sin(Math.PI * Math.min(1, t / 0.35)) ** 2; low += (0.05 + 0.4 * e) * (noise() - low); return low * e * 0.8; });
save("pop.wav", 0.12, (t) => Math.sin(2 * Math.PI * (420 * t + 900 * t * t)) * Math.exp(-t * 38) * 0.8);
save("thud.wav", 0.4, (t) => (Math.sin(2 * Math.PI * (55 * t + 4 * (1 - Math.exp(-t * 30)))) * Math.exp(-t * 11) + noise() * Math.exp(-t * 90) * 0.25) * 0.9);

// A calm bed: slow chords with a soft plucked pattern, 72 bpm.
const chords = [[45, 52, 57, 60], [41, 48, 57, 60], [48, 55, 60, 64], [43, 50, 59, 62]];
const hz = (m: number) => 440 * 2 ** ((m - 69) / 12);
const beat = 60 / 72;
save("drift.wav", beat * 64, (t) => {
  let s = 0;
  for (const c of [Math.floor(t / (beat * 4)) - 1, Math.floor(t / (beat * 4))]) {
    if (c < 0) continue;
    const local = t - c * beat * 4;
    const e = Math.min(1, local / 1.2) * Math.max(0, Math.min(1, (beat * 4 + 1.2 - local) / 1.2));
    for (const m of chords[c % 4]!) s += (Math.sin(2 * Math.PI * hz(m) * t) + 0.35 * Math.sin(2 * Math.PI * hz(m) * 2.003 * t)) * e * 0.055;
  }
  for (let k = 0; k < 4; k++) {
    const n = Math.floor(t / (beat / 2)) - k;
    if (n < 0) continue;
    const local = t - n * (beat / 2);
    const chord = chords[Math.floor(n / 8) % 4]!;
    s += Math.sin(2 * Math.PI * hz(chord[[0, 2, 3, 1, 2, 3, 2, 1][n % 8]!]! + 12) * local) * Math.exp(-local * 5) * 0.12 * Math.min(1, local * 200);
  }
  return s;
});
