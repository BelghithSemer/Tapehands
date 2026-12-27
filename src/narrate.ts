import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { logEvent } from "./events.ts";
import { newTimeline, readTimeline, timelinePath, writeTimeline, type Timeline } from "./timeline.ts";
import { pcm, replaceFile, run, tools, TOOLS, wav } from "./tools.ts";

/** A reel without a speaker: a written script, read aloud by a voice on this computer. */
export const Script = z.strictObject({
  language: z.enum(["ar", "fr", "en"]),
  /** "kokoro:ff_siwis", or "windows:Microsoft Zira Desktop" for a voice that comes with Windows. */
  voice: z.string().regex(/^(kokoro:[a-z]{2}_[a-z]+|windows:[\p{L}\p{N} ()._-]+)$/u, { message: 'voice looks like "kokoro:ff_siwis" or "windows:Microsoft Zira Desktop"' }),
  speed: z.number().min(0.5).max(2).default(1),
  lines: z.array(z.strictObject({
    /** What the captions show. */
    text: z.string().trim().min(1).max(400),
    /** How to pronounce it, when the voice gets a name wrong. */
    say: z.string().trim().min(1).max(500).optional(),
    /** Seconds of quiet after the line. */
    pause: z.number().min(0).max(3).default(0.28),
  })).min(1).max(60),
});
export type Script = z.infer<typeof Script>;
/** Where each written line is in the recording. */
export interface Line { text: string; start: number; end: number }

const RATE = 48000;
export const python = () => path.join(TOOLS, "voice", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
export const voiceEnv = () => ({ HYPERFRAMES_NO_TELEMETRY: "1", DO_NOT_TRACK: "1", HYPERFRAMES_PYTHON: python() });
export const voiceReady = () => fs.existsSync(path.join(TOOLS, "voice", ".done"));

/** Read by Windows itself. The text and the paths are arguments, never part of the program. */
const SPEAK = `param([string]$Text,[string]$Out,[string]$Voice,[int]$Rate)
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.SelectVoice($Voice); $s.Rate = $Rate
$f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(22050,[System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,[System.Speech.AudioFormat.AudioChannel]::Mono)
$s.SetOutputToWaveFile($Out,$f); $s.Speak([IO.File]::ReadAllText($Text,[Text.Encoding]::UTF8)); $s.Dispose()
`;

async function speak(text: string, s: Script, file: string): Promise<void> {
  const words = `${file}.txt`, made = `${file}.new.wav`;
  fs.writeFileSync(words, text);
  const name = s.voice.slice(s.voice.indexOf(":") + 1);
  try {
    if (s.voice.startsWith("windows:")) {
      if (process.platform !== "win32") throw new Error("Windows voices only exist on Windows. Use a kokoro voice.");
      const script = `${file}.ps1`;
      fs.writeFileSync(script, SPEAK);
      try { await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, words, made, name, String(Math.round(Math.max(-10, Math.min(10, (s.speed - 1) * 10))))]); }
      finally { fs.rmSync(script, { force: true }); }
    } else {
      if (!voiceReady()) throw new Error('the natural voices are not installed. Ask the user, then run "npm run setup -- voice" (about 370 MB).');
      await run(process.execPath, [tools.hyperframes(), "tts", "--text-file", words, "--output", made, "--voice", name, "--speed", String(s.speed), ...(name.startsWith("f") ? ["--lang", "fr-fr"] : [])], { env: voiceEnv() });
    }
    replaceFile(made, file);
  } finally {
    fs.rmSync(words, { force: true });
    fs.rmSync(made, { force: true });
  }
}

/** Without the quiet at both ends, so the pauses are the ones the script asks for. */
export function trimmed(samples: Int16Array, rate: number, room = 0.02): Int16Array {
  const loud = (v: number) => Math.abs(v) > 260; // about -42 dB
  let a = 0, b = samples.length - 1;
  while (a < b && !loud(samples[a]!)) a++;
  while (b > a && !loud(samples[b]!)) b--;
  return samples.slice(Math.max(0, a - Math.round(room * rate)), Math.min(samples.length, b + 1 + Math.round(room * rate * 3)));
}

/** Lines one after another, with their pauses. */
export function lay(parts: { samples: Int16Array; text: string; pause: number }[], rate: number): { samples: Int16Array; lines: Line[] } {
  const lead = Math.round(0.15 * rate), tail = Math.round(0.6 * rate);
  const gaps = parts.map((p, i) => (i === parts.length - 1 ? tail : Math.round(p.pause * rate)));
  const samples = new Int16Array(lead + parts.reduce((n, p, i) => n + p.samples.length + gaps[i]!, 0));
  let at = lead;
  const lines = parts.map((p, i) => {
    samples.set(p.samples, at);
    const line = { text: p.text, start: at / rate, end: (at + p.samples.length) / rate };
    at += p.samples.length + gaps[i]!;
    return line;
  });
  return { samples, lines };
}

/** Make or update a project from a script. Word ids come from the script, so a plan survives a new voice. */
export async function narrate(dir: string, name: string, script: Script): Promise<void> {
  const old = fs.existsSync(timelinePath(dir)) ? readTimeline(dir) : null;
  if (old && !old.tracks.words.params.lines) throw new Error(`project "${name}" was made from a video. Pick another name.`);
  const folder = path.join(dir, "work", "lines");
  fs.mkdirSync(folder, { recursive: true });
  logEvent(dir, "voice", "start", "narration.wav", { voice: script.voice, lines: script.lines.length });
  const used = new Set<string>();
  const parts: { samples: Int16Array; text: string; pause: number }[] = [];
  for (const [i, l] of script.lines.entries()) {
    const said = l.say ?? l.text;
    const id = createHash("sha1").update(JSON.stringify([said, script.voice, script.speed])).digest("hex").slice(0, 16);
    const file = path.join(folder, `${id}.wav`);
    used.add(`${id}.wav`);
    if (!fs.existsSync(file)) await speak(said, script, file);
    const samples = trimmed(await pcm(file, RATE), RATE);
    if (samples.length < RATE * 0.1) throw new Error(`the voice said nothing for line ${i + 1}: "${l.text}"`);
    parts.push({ samples, text: l.text, pause: l.pause });
    logEvent(dir, "voice", "speak", `line ${i + 1}`, { line: i + 1, of: script.lines.length });
  }
  const { samples, lines } = lay(parts, RATE);
  const source = path.join(dir, "narration.wav");
  fs.writeFileSync(`${source}.tmp`, wav(samples, RATE));
  replaceFile(`${source}.tmp`, source);
  for (const f of fs.readdirSync(folder)) if (!used.has(f) && !f.startsWith("heard-")) fs.rmSync(path.join(folder, f), { force: true });

  const keep = (w: keyof Timeline["tracks"]) => ({ ...(old?.tracks[w].params ?? {}) });
  const { edits: _, takes: __, ...cutter } = keep("cutter"); // hand cuts belonged to the old recording
  writeTimeline(dir, newTimeline(name, { path: source, width: 1080, height: 1920, fps: 30, hdr: false, faceless: true, bytes: fs.statSync(source).size, focus: { x: 0.5, y: 0.5 } }, samples.length / RATE, {
    words: { language: script.language, lines },
    // Made by a machine: there is no room noise to remove.
    voice: { ...keep("voice"), noiseReduction: 0 },
    cutter, captions: keep("captions"), broll: keep("broll"), graphics: keep("graphics"), music: keep("music"),
  }));
  logEvent(dir, "project", "create", "timeline.json", { source });
}

const mark = /^[^\p{L}\p{N}%‰$€£+°]+$/u;
/** Words as captions show them: French marks such as " ?" stay with their word. */
export function split(text: string): string[] {
  const out: string[] = [];
  let opening = "";
  for (const w of text.trim().split(/\s+/)) {
    if (/^[«“„(¿¡\[]+$/u.test(w)) { opening += `${w}\u00a0`; continue; }
    if (mark.test(w) && out.length) out[out.length - 1] += `\u00a0${w}`;
    else { out.push(opening + w); opening = ""; }
  }
  return out;
}

const plain = (s: string) => s.normalize("NFD").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/**
 * Give written words the times at which they were heard. Words that were heard
 * as something else (numbers, names) share the time between their neighbours,
 * longer words getting more of it.
 */
export function align(written: string[], heard: { text: string; start: number; end: number }[], line: { start: number; end: number }): { start: number; end: number }[] {
  const a = written.map(plain), b = heard.map((h) => plain(h.text));
  const best = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) best[i]![j] = a[i] && a[i] === b[j] ? best[i + 1]![j + 1]! + 1 : Math.max(best[i + 1]![j]!, best[i]![j + 1]!);
  const times: ({ start: number; end: number } | null)[] = a.map(() => null);
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] && a[i] === b[j]) times[i++] = { start: heard[j]!.start, end: heard[j++]!.end };
    else if (best[i + 1]![j]! >= best[i]![j + 1]!) i++;
    else j++;
  }
  for (let i = 0; i < times.length; ) {
    if (times[i]) { i++; continue; }
    let to = i;
    while (to < times.length && !times[to]) to++;
    const from = times[i - 1]?.end ?? line.start;
    const until = Math.max(from, times[to]?.start ?? line.end);
    const size = (k: number) => Math.max(2, a[k]!.length);
    const total = a.slice(i, to).reduce((s, _, k) => s + size(i + k), 0);
    let at = from;
    for (; i < to; i++) { const end = at + ((until - from) * size(i)) / total; times[i] = { start: at, end }; at = end; }
  }
  return times as { start: number; end: number }[];
}
