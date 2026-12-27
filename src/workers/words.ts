import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { measure, phrases, silences } from "../audio.ts";
import { logEvent } from "../events.ts";
import type { Range } from "../timemap.ts";
import type { Timeline, Word } from "../timeline.ts";
import { pcm, run, tools, wav } from "../tools.ts";
import { align, split, type Line } from "../narrate.ts";

export interface RawWord { text: string; confidence: number; mark: number; lang: string }

interface WhisperJson {
  result: { language: string };
  transcription: { tokens: { text: string; p: number; t_dtw: number; offsets: { from: number; to: number } }[] }[];
}

const RATE = 16000;
/** Marks that are not spoken. Signs such as % and € are, so they keep their timing. */
const punctuation = /^[^\p{L}\p{N}%‰$€£+°]+$/u;

/**
 * Whisper splits Arabic letters across tokens, so the file is read as bytes and
 * only decoded once a whole word has been put together.
 */
export function parseWhisper(file: Buffer, offset: number): { lang: string; words: RawWord[] } {
  const json = JSON.parse(file.toString("latin1")) as WhisperJson;
  const lang = json.result.language;
  const words: { bytes: string; p: number[]; mark: number }[] = [];
  for (const seg of json.transcription) {
    for (const t of seg.tokens) {
      if (t.text.startsWith("[_")) continue;
      if (t.text.startsWith(" ") || words.length === 0) words.push({ bytes: "", p: [], mark: -1 });
      const w = words.at(-1)!;
      w.bytes += t.text;
      w.p.push(t.p);
      // The alignment mark of a comma drifts into the pause after it: ignore it.
      if (!punctuation.test(Buffer.from(t.text, "latin1").toString("utf8"))) w.mark = offset + (t.t_dtw >= 0 ? t.t_dtw / 100 : t.offsets.to / 1000);
    }
  }
  const out: RawWord[] = [];
  let opening = "";
  for (const w of words) {
    let text = opening + Buffer.from(w.bytes, "latin1").toString("utf8").trim();
    // An opening quote or bracket belongs to the word after it.
    opening = /[«“„(¿¡\[]+$/u.exec(text)?.[0] ?? "";
    if (opening) text = text.slice(0, -opening.length).trim();
    if (!text) continue;
    // Punctuation on its own (" ?" in French) belongs to the word before it.
    if (punctuation.test(text)) {
      if (out.length) out.at(-1)!.text += text;
      continue;
    }
    // Arabic "and" is written joined to its word; Whisper sometimes leaves it alone.
    if (out.at(-1)?.text === "و") text = out.pop()!.text + text;
    out.push({ text, lang, mark: w.mark, confidence: Math.min(1, Math.max(0, w.p.reduce((a, b) => a + b, 0) / w.p.length)) });
  }
  return { lang, words: out };
}

/**
 * Whisper's alignment mark falls just before the next word begins. Pauses are
 * then measured in the sound itself, which gives exact edges where it matters.
 */
export function placeWords(raw: RawWord[], quiet: Range[], phrase: Range, lead = 0.05): Range[] {
  const placed: Range[] = [];
  let start = phrase.start;
  raw.forEach((w, i) => {
    const mark = Math.min(Math.max(w.mark, start), phrase.end);
    const next = raw[i + 1];
    const limit = next ? Math.min(Math.max(next.mark, mark), phrase.end) : phrase.end;
    const between = quiet.filter((q) => q.end > mark - 0.1 && q.start > start + 0.03 && q.start < limit);
    // Normally the pause right after the word. If the mark came early, the last pause before the next word.
    const pause = between.find((q) => q.start < mark + 0.4) ?? between.findLast((q) => q.end - q.start >= 0.3 && q.end < limit);
    let end: number;
    let following: number;
    if (pause) {
      end = pause.start;
      following = Math.min(pause.end, Math.max(limit, pause.start));
    } else {
      end = following = next ? Math.min(mark + lead, Math.max(mark, limit - 0.02)) : phrase.end;
    }
    end = Math.max(end, start + 0.02);
    placed.push({ start, end });
    start = Math.max(following, end);
  });
  return placed;
}

/**
 * Two ways Whisper goes wrong that can be seen from the sound alone: speech with
 * no words on it, and repeated words squeezed in after the speech has ended.
 */
export function suspicious(placed: Range[], quiet: Range[], phrase: Range): string | null {
  let squeezed = 0;
  for (const p of placed) {
    squeezed = p.end - p.start < 0.035 ? squeezed + 1 : 0;
    if (squeezed >= 3) return `repeated words near ${p.start.toFixed(1)} s`;
  }
  let cursor = phrase.start;
  for (const q of [...quiet, { start: phrase.end, end: phrase.end }]) {
    const end = Math.min(q.start, phrase.end);
    if (end - cursor >= 0.3) {
      const covered = placed.reduce((sum, p) => sum + Math.max(0, Math.min(p.end, end) - Math.max(p.start, cursor)), 0);
      if (covered < 0.3 * (end - cursor)) return `speech without words at ${cursor.toFixed(1)} s`;
    }
    cursor = Math.max(cursor, q.end);
    if (cursor >= phrase.end) break;
  }
  return null;
}

const ms = (t: number) => Math.round(t * 1000) / 1000;

export async function words(dir: string, t: Timeline, params: Record<string, unknown>): Promise<Word[]> {
  const allowed = (params.languages as string[] | undefined) ?? ["ar", "fr", "en"];
  const forced = (params.language as string | undefined) ?? "auto";
  const fixes = (params.fixes as Record<string, { was: string; text: string }> | undefined) ?? {};
  const work = path.join(dir, "work", "words");
  fs.mkdirSync(work, { recursive: true });
  for (const f of fs.readdirSync(work)) fs.rmSync(path.join(work, f), { force: true });

  const samples = await pcm(t.source.path, RATE);
  const level = measure(samples, RATE);
  const quiet = silences(level, 0.12);
  // A narrated reel was written first: its words are known, and only their times are listened for.
  const written = params.lines as Line[] | undefined;
  const list: Range[] = written ?? phrases(level, Math.min(t.duration, samples.length / RATE));

  const common = ["-m", tools.model(), "-t", "8"];
  const heard: { words: RawWord[]; placed: Range[] }[] = [];
  let previous = allowed[0]!;
  // Times inside a line that has not changed are kept, so one new line does not mean listening to all of them.
  const memory = path.join(dir, "work", "lines");
  const remembered = new Set<string>();
  for (let i = 0; i < list.length; i++) {
    const p = list[i]!;
    const from = Math.max(0, p.start - 0.25);
    const to = Math.min(samples.length / RATE, p.end + 0.25);
    const base = path.join(work, `phrase-${String(i).padStart(3, "0")}`);
    const cache = written && path.join(memory, `heard-${createHash("sha1").update(written[i]!.text).update(Buffer.from(samples.slice(Math.round(p.start * RATE), Math.round(p.end * RATE)).buffer)).digest("hex").slice(0, 16)}.json`);
    if (cache) {
      remembered.add(path.basename(cache));
      if (fs.existsSync(cache)) {
        const k = JSON.parse(fs.readFileSync(cache, "utf8")) as { words: RawWord[]; placed: Range[] };
        heard.push({ words: k.words, placed: k.placed.map((x) => ({ start: x.start + p.start, end: x.end + p.start })) });
        continue;
      }
    }
    fs.writeFileSync(`${base}.wav`, wav(samples.slice(Math.round(from * RATE), Math.round(to * RATE)), RATE));

    let lang = forced;
    if (forced === "auto") {
      // Naming the language needs only a small window, so it costs a few seconds.
      const { stderr } = await run(tools.whisper(), [...common, "-l", "auto", "-dl", "-ac", "448", `${base}.wav`]);
      const m = /auto-detected language: (\w+) \(p = ([\d.]+)\)/.exec(stderr);
      const sure = m && allowed.includes(m[1]!) && Number(m[2]) >= 0.5;
      lang = sure ? m[1]! : previous;
      if (!sure) logEvent(dir, "words", "unsure-language", `phrase ${i}`, { heard: m?.[1] ?? "none", using: lang });
    }
    previous = lang;

    const listen = async (context: number) => {
      await run(tools.whisper(), [...common, "-l", lang, "-bs", "5", "-ac", String(context), "-dtw", "large.v3.turbo", "-nfa", "-sns", "-np", "-ojf", "-of", base, `${base}.wav`]);
      const { words: found } = parseWhisper(fs.readFileSync(`${base}.json`), from);
      const placed = placeWords(found, quiet, p);
      return { words: found, placed, problem: suspicious(placed, quiet, p) };
    };
    // Whisper normally pads to 30 s (1500 steps). A window about twice the phrase
    // is faster and still reliable; tighter ones skip and repeat sentences.
    const context = params.fullWindow ? 0 : Math.min(1500, Math.max(768, Math.ceil(((to - from) * 50 + 512) / 64) * 64));
    let r = await listen(context);
    if (written) {
      const texts = split(written[i]!.text);
      const times = align(texts, r.words.map((w, k) => ({ text: w.text, ...r.placed[k]! })), p);
      r = { words: texts.map((text) => ({ text, lang, mark: 0, confidence: 1 })), placed: times, problem: null };
    }
    if (r.problem && context > 0 && context < 1500) {
      logEvent(dir, "words", "retry", `phrase ${i}`, { why: r.problem });
      const full = await listen(0);
      if (!full.problem || full.words.length > r.words.length) r = full;
    }
    if (r.problem) {
      console.warn(`check phrase ${i} (${p.start.toFixed(1)}-${p.end.toFixed(1)} s): ${r.problem}`);
      logEvent(dir, "words", "warning", `phrase ${i}`, { why: r.problem });
    }
    if (cache) fs.writeFileSync(cache, JSON.stringify({ words: r.words, placed: r.placed.map((x) => ({ start: x.start - p.start, end: x.end - p.start })) }));
    logEvent(dir, "words", "transcribe", `phrase ${i}`, { start: ms(p.start), end: ms(p.end), lang, words: r.words.length });
    heard.push(r);
  }

  if (written) for (const f of fs.readdirSync(memory)) if (f.startsWith("heard-") && !remembered.has(f)) fs.rmSync(path.join(memory, f), { force: true });

  const items: Word[] = [];
  heard.forEach((h) => {
    h.placed.forEach((at, j) => {
      const w = h.words[j]!;
      const id = `w${String(items.length + 1).padStart(4, "0")}`;
      const fix = fixes[id];
      if (fix && fix.was !== w.text) logEvent(dir, "words", "skip-fix", id, { expected: fix.was, found: w.text });
      const start = Math.max(ms(at.start), items.at(-1)?.end ?? 0);
      items.push({
        id, start, end: Math.min(Math.max(ms(at.end), start), t.duration), type: "word",
        props: { text: fix && fix.was === w.text ? fix.text : w.text, lang: w.lang, confidence: ms(w.confidence) },
      });
    });
  });
  if (items.length === 0) throw new Error("no speech was recognised in this clip");
  return items;
}
