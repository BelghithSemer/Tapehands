import fs from "node:fs";
import path from "node:path";
import { assetName, paperCss, paperScene, shots } from "./paper.ts";
import { lookOf } from "./look.ts";
import { early, type Piece } from "./reuse.ts";
import { ffmpeg, probe, ROOT } from "./tools.ts";
import { ASSETS } from "./assets.ts";
import { mapRange, sourceToOutput } from "./timemap.ts";
import { timeMapOf, type Timeline } from "./timeline.ts";

export const WIDTH = 1080;
export const HEIGHT = 1920;
/** Clear of Instagram's own buttons and text: 14% top, 35% bottom, 6% each side. */
export const SAFE = { top: 269, bottom: 1248, left: 65, right: 1015 };

export interface CaptionStyle { size: number; bottom: number; accent: string; color: string }

export function captionStyle(params: Record<string, unknown>): CaptionStyle {
  const size = Math.min(160, Math.max(40, Number(params.size ?? 88)));
  // Two lines must fit above `bottom`, and `bottom` must stay in the safe area.
  const bottom = Math.min(SAFE.bottom, Math.max(SAFE.top + Math.ceil(size * 2.6), Number(params.bottom ?? 1220)));
  const hex = (v: unknown, fallback: string) => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v : fallback);
  return { size, bottom, accent: hex(params.accent, "#ffd23f"), color: hex(params.color, "#ffffff") };
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const sec = (n: number) => String(Math.round(n * 10000) / 10000);

/** Bottom edge of captions that sit above the pictures. */
export const TOP_BOTTOM = 500;
/** Caption style of a project: its template and look, then what was set by hand. */
export function styleOf(t: Timeline) {
  if (t.template !== "paper") return captionStyle(t.tracks.captions.params);
  const look = lookOf(t.tracks.graphics.params);
  return captionStyle({ accent: look.accent, size: 78, ...(look.captions === "top" ? { bottom: TOP_BOTTOM } : {}), ...t.tracks.captions.params });
}

export interface PlacedCaption { id: string; start: number; end: number }

/** With a split screen, captions sit on the join between the halves. */
export const SPLIT_BOTTOM = 1010;

/** Captions in output time, starting on the frame that contains the first word. */
export function placeCaptions(t: Timeline): PlacedCaption[] {
  const map = timeMapOf(t);
  const placed = t.tracks.captions.items.map((c) => {
    const start = sourceToOutput(map, c.start);
    const parts = mapRange(map, { start: c.start, end: c.end });
    if (start === null || !parts.length) throw new Error(`${c.id} points at a moment that was cut. Re-run captions.`);
    return { id: c.id, start: Math.floor(start * t.fps + 1e-6) / t.fps, end: Math.ceil(parts[0]!.end * t.fps - 1e-6) / t.fps };
  });
  placed.forEach((p, i) => {
    const next = placed[i + 1];
    if (next) p.end = Math.min(p.end, next.start);
    p.end = Math.min(p.end, map.duration);
  });
  return placed;
}

const FONTS: [family: string, file: string, range: string][] = [
  ["TH Latin", "@fontsource/inter/files/inter-latin-800-normal.woff2", "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+20AC,U+2122,U+2212"],
  ["TH Latin", "@fontsource/inter/files/inter-latin-ext-800-normal.woff2", "U+0100-0130,U+0132-0151,U+0154-02BA,U+1E00-1EFF"],
  ["TH Serif", "@fontsource/fraunces/files/fraunces-latin-900-normal.woff2", "U+0000-00FF,U+0131,U+0152-0153,U+02C6,U+02DA,U+02DC,U+2000-206F,U+20AC,U+2122,U+2212"],
  ["TH Serif", "@fontsource/fraunces/files/fraunces-latin-ext-900-normal.woff2", "U+0100-0130,U+0132-0151,U+0154-02BA,U+1E00-1EFF"],
  ["TH Arabic", "@fontsource/cairo/files/cairo-arabic-800-normal.woff2", "U+0600-06FF,U+0750-077F,U+0870-08FF,U+200C-200E,U+FB50-FDFF,U+FE70-FEFC"],
];

/** Bring pictures and clips to a size and frame rate the renderer handles quickly. */
async function copyAssets(t: Timeline, out: string): Promise<void> {
  const map = timeMapOf(t);
  for (const i of t.tracks.broll.items.filter((b) => b.type === "clip")) {
    const { duration } = await probe(path.join(ASSETS, i.props.file));
    const needed = i.props.from + mapRange(map, i).reduce((sum, r) => sum + r.end - r.start, 0) - i.props.delay;
    if (duration < needed - 0.1) throw new Error(`broll: ${i.props.file} is ${duration.toFixed(1)} s long but its scene needs ${needed.toFixed(1)} s. End the scene sooner or use another clip.`);
  }
  const files = new Map<string, boolean>();
  for (const i of t.tracks.broll.items) files.set(i.props.file, i.type === "clip");
  for (const i of t.tracks.graphics.items) if (i.type === "row") files.set(i.props.file, false);
  const names = [...files.keys()].map(assetName);
  if (new Set(names).size !== names.length) throw new Error("two assets share the same file name");
  fs.mkdirSync(path.join(out, "media"), { recursive: true });
  await Promise.all([...files].map(([file, clip]) => {
    const to = path.join(out, "media", assetName(file));
    const size = "scale='min(1600,iw)':'min(1600,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos";
    return ffmpeg(["-i", path.join(ASSETS, file), ...(clip ? ["-an", "-vf", `fps=${t.fps},${size},format=yuv420p`, "-c:v", "libx264", "-crf", "15", "-preset", "veryfast", "-g", "15"] : ["-vf", size, "-frames:v", "1", "-update", "1", "-q:v", "2"]), to]);
  }));
}

export interface Composition { out: string; pieces: Piece[]; everything: string }

/** Write the HyperFrames project: the cut clip with captions on top. The sound is added after the picture. */
export async function compose(dir: string, t: Timeline): Promise<Composition> {
  const out = path.join(dir, "work", "render");
  fs.mkdirSync(path.join(out, "fonts"), { recursive: true });
  const css = FONTS.map(([family, file, range]) => {
    const name = path.basename(file);
    fs.copyFileSync(path.join(ROOT, "node_modules", file), path.join(out, "fonts", name));
    return `@font-face{font-family:"${family}";src:url("fonts/${name}") format("woff2");font-weight:800 900;unicode-range:${range}}`;
  }).join("\n");
  fs.copyFileSync(path.join(ROOT, "node_modules/gsap/dist/gsap.min.js"), path.join(out, "gsap.min.js"));

  const map = timeMapOf(t);
  const paper = t.template === "paper";
  const look = lookOf(t.tracks.graphics.params);
  const style = styleOf(t);
  if (paper) {
    await copyAssets(t, out);
    await ffmpeg(["-f", "lavfi", "-i", `color=${look.light}:s=${WIDTH}x${HEIGHT}`, "-vf", look.edges === "clean" ? "null" : "noise=c0s=9:c0_seed=11:allf=0,gblur=sigma=0.7", "-frames:v", "1", "-update", "1", path.join(out, "ground.png")]);
  }
  const split = paper && !t.source.faceless ? shots(t, map, 0.12).filter((s) => s.layout === "split") : [];
  const scene = paper ? paperScene(t, map, (f) => `media/${assetName(f)}`) : { html: "", script: "", pieces: t.source.faceless ? [] : [{ id: "base", start: 0, end: map.duration, code: "", intro: 0, outro: 0, footage: true }] };
  const placed = placeCaptions(t);
  const captions: Piece[] = [];
  const clips = t.tracks.captions.items.map((c, i) => {
    const p = placed[i]!;
    // Plain inline spans, not isolated ones, so English inside Arabic keeps its reading order.
    const text = c.props.words.map((w, j) => (j === c.props.key ? `<span class="key">${esc(w.text)}</span>` : esc(w.text))).join(" ");
    const mid = (p.start + p.end) / 2;
    const seam = split.some((s) => mid >= s.start && mid < s.end) ? ` style="height:${SPLIT_BOTTOM - SAFE.top}px"` : "";
    const inner = `${seam}><p dir="${c.props.dir}">${text}</p></div>`;
    // Numbered by its place in the list, so the name is left out of what makes it the same.
    captions.push({ id: "caption", start: p.start, end: p.end, code: inner, intro: 0.12, outro: 0 });
    return `<div id="${c.id}" class="clip caption" data-start="${early(p.start)}" data-duration="${sec(early(p.end) - early(p.start))}" data-track-index="2"${inner}`;
  }).join("\n");

  // The length needs all its decimals: rounded to four, some lengths make the renderer add a frame.
  const html = `<!doctype html>
<html lang="${esc(t.tracks.words.items[0]?.props.lang ?? "en")}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=${WIDTH}, height=${HEIGHT}">
<script src="gsap.min.js"></script>
<style>
${css}
*{margin:0;padding:0;box-sizing:border-box}
body{background:#000}
#root{position:relative;width:${WIDTH}px;height:${HEIGHT}px;overflow:hidden}
#base{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.caption{position:absolute;left:${SAFE.left}px;width:${SAFE.right - SAFE.left}px;top:${SAFE.top}px;height:${style.bottom - SAFE.top}px;display:flex;align-items:flex-end;justify-content:center}
.caption p{max-width:100%;text-align:center;text-wrap:balance;font:800 ${style.size}px/1.25 "TH Latin","TH Arabic",sans-serif;color:${style.color};-webkit-text-stroke:${Math.round(style.size * 0.13)}px #101010;paint-order:stroke fill;text-shadow:0 4px 14px rgba(0,0,0,.45)}
.caption p[dir=ltr]{letter-spacing:-.015em}
.key{color:${style.accent}}
.caption{z-index:20}
${paper ? paperCss(look) : ""}</style>
</head>
<body>
<div id="root" data-composition-id="main" data-start="0" data-duration="${map.duration.toFixed(6)}" data-fps="${t.fps}" data-width="${WIDTH}" data-height="${HEIGHT}">
${paper ? '<img id="ground" src="ground.png" alt="">' : ""}
${t.source.faceless || paper ? "" : `<video id="base" src="base.mp4" data-start="0" data-duration="${sec(map.duration)}" data-track-index="0" muted playsinline></video>`}
${scene.html}
${clips}
</div>
<script>
window.__timelines = window.__timelines || {};
document.fonts.ready.then(() => Promise.all([document.fonts.load('800 40px "TH Latin"', "Aé"), document.fonts.load('900 40px "TH Serif"', "Aé"), document.fonts.load('800 40px "TH Arabic"', "\u0639")])).then(() => {
  const tl = gsap.timeline({ paused: true });
  ${scene.script.replaceAll("\n", "\n  ")}
  document.querySelectorAll(".caption").forEach((c) => {
    const p = c.firstElementChild;
    // Very long words shrink to fit instead of leaving the safe area.
    let size = ${style.size};
    while (size > 36 && (p.scrollWidth > c.clientWidth || p.offsetHeight > size * 2.7)) p.style.fontSize = (size -= 4) + "px";
    tl.fromTo(p, { scale: 0.92 }, { scale: 1, duration: 0.12, ease: "power2.out" }, Number(c.dataset.start));
  });
  window.__timelines.main = tl;
});
</script>
</body>
</html>
`;
  fs.writeFileSync(path.join(out, "index.html"), html);
  // What every frame shares. If any of this changes, nothing can be used again.
  const styles = html.slice(html.indexOf("<style>"), html.indexOf("</style>"));
  const everything = JSON.stringify([1, styles, t.template, t.source.path, t.source.bytes, t.source.focus, t.source.hdr, t.tracks.colour.items[0]?.props ?? null]);
  const stamp = (code: string) => t.tracks.broll.items.concat(t.tracks.graphics.items.filter((i) => i.type === "row") as never[]).filter((i) => code.includes(`media/${assetName(i.props.file)}`)).map((i) => { const s = fs.statSync(path.join(ASSETS, i.props.file)); return `${i.props.file}:${s.size}:${s.mtimeMs}`; }).join();
  return { out, everything, pieces: [...scene.pieces.map((p) => ({ ...p, code: p.code + stamp(p.code) })), ...captions] };
}
