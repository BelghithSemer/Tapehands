import path from "node:path";
import type { Broll, Graphic, Timeline } from "./timeline.ts";
import { mapRange, sourceToOutput, type TimeMap } from "./timemap.ts";

/** The "Paper" template: cream stock, torn prints, cut-out circles, heavy serif, one accent. */
export const PAPER = { ground: "#efe5d2", sheet: "#fffcf4", ink: "#1d1a16", accent: "#d8401f" };

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const n = (v: number) => String(Math.round(v * 1000) / 1000);

function random(seed: number): () => number {
  let s = (seed * 7919 + 13) % 2147483647;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

/** A torn rectangle as a clip-path. Depth is in pixels. The same seed always tears the same way. */
export function torn(w: number, h: number, depth: number, seed: number): string {
  const r = random(seed);
  const points: string[] = [];
  const side = (length: number, put: (along: number, inset: number) => [number, number]) => {
    const steps = Math.max(6, Math.round(length / 16));
    let drift = 0.5;
    for (let i = 0; i < steps; i++) {
      drift = Math.min(1, Math.max(0, drift + (r() - 0.5) * 0.7));
      const [x, y] = put((i + (r() - 0.5) * 0.5) / steps, depth * (0.65 * drift + 0.35 * r()));
      points.push(`${n(Math.min(w, Math.max(0, x)))}px ${n(Math.min(h, Math.max(0, y)))}px`);
    }
  };
  side(w, (a, d) => [a * w, d]);
  side(h, (a, d) => [w - d, a * h]);
  side(w, (a, d) => [w - a * w, h - d]);
  side(h, (a, d) => [d, h - a * h]);
  return `polygon(${points.join(",")})`;
}

/** A circle cut out by hand with scissors: slightly faceted. */
function snipped(size: number, seed: number): string {
  const r = random(seed);
  const c = size / 2;
  return `polygon(${Array.from({ length: 34 }, (_, i) => {
    const a = (i / 34) * Math.PI * 2;
    const d = c * (0.965 + 0.035 * r());
    return `${n(c + Math.cos(a) * d)}px ${n(c + Math.sin(a) * d)}px`;
  }).join(",")})`;
}

export const paperCss = `
body,#root{background:${PAPER.ground}}
#ground{position:absolute;inset:0;width:100%;height:100%}
.item{position:absolute;visibility:hidden}
.print{filter:drop-shadow(0 10px 14px rgba(60,40,15,.32))}
.sheet,.face{position:absolute;overflow:hidden}
.speaker{position:absolute;visibility:hidden}
.cover{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.sheet{inset:0;background:${PAPER.sheet}}
.face img,.face video{position:absolute;max-width:none}
.serif{font-family:"TH Serif","TH Arabic",serif;font-weight:900;color:${PAPER.ink};line-height:1;text-align:center;text-wrap:balance}
.serif:dir(ltr){letter-spacing:-.025em}
.serif:dir(rtl){line-height:1.3}
.serif b{font-weight:900;color:${PAPER.accent}}
.count{color:${PAPER.accent};white-space:nowrap;font-variant-numeric:tabular-nums lining-nums}
.strip{display:inline-block;background:${PAPER.sheet};padding:.14em .38em .22em;box-shadow:0 8px 16px rgba(60,40,15,.25)}
.label{background:${PAPER.accent};color:${PAPER.sheet};padding:.28em .55em .34em;width:max-content;max-width:900px;white-space:nowrap}
.caption p{font-family:"TH Serif","TH Arabic",serif;font-weight:900;color:${PAPER.ink};-webkit-text-stroke:0;text-shadow:none;background:${PAPER.sheet};padding:.22em .5em .3em;line-height:1.12;box-shadow:0 8px 16px rgba(60,40,15,.25)}

`;

type Speaker = Extract<Graphic, { type: "speaker" }>;
type Placed = Broll | Exclude<Graphic, Speaker>;
export interface Scene { html: string; script: string }

export interface Shot { layout: Speaker["props"]["layout"]; focusY: number; zoom: number; start: number; end: number }

/** The speaker's layout for every moment of the edit: planned stretches, and full frame in between. */
export function shots(t: Timeline, map: TimeMap, lead: number): Shot[] {
  const full = { layout: "full" as const, focusY: 0.35, zoom: 1 };
  const frame = (s: number) => Math.round(s * t.fps) / t.fps;
  const out: Shot[] = [];
  let at = 0;
  const planned = t.tracks.graphics.items.filter((i): i is Speaker => i.type === "speaker").sort((a, b) => a.start - b.start);
  for (const i of planned) {
    const first = sourceToOutput(map, i.start)!;
    const start = Math.max(at, i === planned[0] && i.start <= (t.tracks.words.items[0]?.start ?? 0) ? 0 : frame(first - lead));
    const end = i.end >= t.duration - 0.05 ? map.duration : frame(mapRange(map, i).at(-1)!.end - lead);
    if (end <= start) continue;
    if (start > at) out.push({ ...full, start: at, end: start });
    out.push({ ...i.props, start, end });
    at = end;
  }
  if (at < map.duration) out.push({ ...full, start: at, end: map.duration });
  return out;
}

/** Landscape footage keeps its full width for the smaller layouts, so the face is not cropped tight. */
export const needsWide = (t: Timeline) =>
  !t.source.faceless && t.source.width / t.source.height > 0.75 && t.tracks.graphics.items.some((i) => i.type === "speaker" && i.props.layout !== "full");

function speaker(t: Timeline, map: TimeMap, lead: number, html: string[], js: string[]): void {
  shots(t, map, lead).forEach((s, k) => {
    const id = `speaker-${k}`;
    const [w, h, x, y] = { full: [1080, 1920, 540, 960], card: [970, 1150, 540, 850], corner: [330, 330, 845, 440] }[s.layout] as [number, number, number, number];
    const rim = { full: 0, card: 20, corner: 9 }[s.layout];
    const [iw, ih] = [w - rim * 2, h - rim * 2];
    const wide = s.layout !== "full" && needsWide(t);
    const aspect = wide ? t.source.width / t.source.height : 9 / 16;
    // Cover the opening, then slide the picture so the chosen point is centred.
    const vw = Math.max(iw, ih * aspect) * s.zoom;
    const vh = vw / aspect;
    const left = Math.min(0, Math.max(iw - vw, iw / 2 - vw * (wide ? t.source.focus.x : 0.5)));
    const top = Math.min(0, Math.max(ih - vh, ih / 2 - vh * s.focusY));
    const video = `<video id="${id}-video" src="${wide ? "base-wide.mp4" : "base.mp4"}" data-start="${n(s.start)}" data-duration="${n(s.end - s.start)}" data-media-start="${n(s.start)}" muted playsinline style="position:absolute;max-width:none;width:${n(vw)}px;height:${n(vh)}px;left:${n(left)}px;top:${n(s.layout === "full" && s.zoom === 1 ? 0 : top)}px"></video>`;
    const face = { full: "none", card: torn(iw, ih, 5, 90 + k), corner: "circle(50%)" }[s.layout];
    const sheet = { full: "", card: torn(w, h, 13, 70 + k), corner: snipped(w, 70 + k) }[s.layout];
    const box = `left:${x - w / 2}px;top:${y - h / 2}px;width:${w}px;height:${h}px`;
    // The corner circle floats above B-roll; the other layouts sit under it.
    html.push(`<div id="${id}" class="speaker${rim ? " print" : ""}" style="${box};z-index:${s.layout === "corner" ? 8 : 0}">${sheet ? `<div class="sheet" style="clip-path:${sheet}"></div>` : ""}<div class="face" style="inset:${rim}px;clip-path:${face}">${video}</div></div>`);
    js.push(`tl.set("#${id}",{visibility:"visible"},${n(s.start)});`);
    if (s.layout === "card") js.push(`tl.fromTo("#${id}",{scale:1.1,rotation:0},{scale:1,rotation:${k % 2 ? 1.2 : -1.2},duration:.4,ease:"power3.out"},${n(s.start)});`);
    if (s.layout === "corner") js.push(`tl.fromTo("#${id}",{scale:.4},{scale:1,duration:.38,ease:"back.out(1.6)"},${n(s.start)});`);
    if (s.end < map.duration - 1e-3) js.push(`tl.set("#${id}",{visibility:"hidden"},${n(s.end)});`);
  });
}

/** Everything between the background and the captions, with its animation, in output time. */
export function paperScene(t: Timeline, map: TimeMap, asset: (file: string) => string): Scene {
  const html: string[] = [];
  const js: string[] = [];
  const LEAD = 0.12; // pictures land a touch before the word they belong to
  const LEAVE = 0.16;

  const life = (i: Placed) => {
    const start = Math.max(0, sourceToOutput(map, i.start)! - LEAD) + i.props.delay;
    const parts = mapRange(map, { start: i.start, end: i.end });
    const last = i.end >= t.duration - 0.05;
    return { start, end: last ? map.duration : parts.at(-1)!.end - LEAD, last };
  };
  const animate = (i: Placed, a: ReturnType<typeof life>) => {
    const el = JSON.stringify(`#${i.id}`);
    const r = i.props.rotate;
    const from = {
      pop: `{scale:.3,rotation:${r - 14}}`, rise: `{y:620,rotation:${r + 7}}`, drop: `{y:-520,rotation:${r - 9}}`,
      left: `{x:-900,rotation:${r - 10}}`, right: `{x:900,rotation:${r + 10}}`, fade: `{autoAlpha:0,rotation:${r}}`,
    }[i.props.enter];
    const ease = { pop: "back.out(1.9)", rise: "back.out(1.15)", drop: "back.out(1.25)", left: "back.out(1.1)", right: "back.out(1.1)", fade: "power1.out" }[i.props.enter];
    js.push(`tl.set(${el},{visibility:"visible"},${n(a.start)});`);
    js.push(`tl.fromTo(${el},${from},{x:0,y:0,scale:1,rotation:${r}${i.props.enter === "fade" ? ",autoAlpha:1" : ""},duration:${i.props.enter === "pop" ? 0.38 : 0.5},ease:"${ease}"},${n(a.start)});`);
    if (!a.last) {
      js.push(`tl.to(${el},{scale:.86,opacity:0,duration:${LEAVE},ease:"power2.in"},${n(a.end - LEAVE)});`);
      js.push(`tl.set(${el},{visibility:"hidden"},${n(a.end)});`);
    }
  };
  const box = (i: Placed, w: number, h: number) => `left:${n(i.props.x - w / 2)}px;top:${n(i.props.y - h / 2)}px;width:${n(w)}px;height:${n(h)}px;z-index:${i.props.layer}`;

  if (!t.source.faceless) speaker(t, map, LEAD, html, js);

  t.tracks.broll.items.forEach((i, seed) => {
    const p = i.props;
    const a = life(i);
    if (p.shape === "full") {
      const z = `style="object-position:${n(p.crop.x * 100)}% ${n(p.crop.y * 100)}%"`;
      const media = i.type === "clip"
        ? `<video id="${i.id}-media" class="cover" src="${asset(p.file)}" data-start="${n(a.start)}" data-duration="${n(a.end - a.start)}" data-media-start="${n(p.from)}" muted playsinline ${z}></video>`
        : `<img id="${i.id}-media" class="cover" src="${asset(p.file)}" alt="" ${z}>`;
      html.push(`<div id="${i.id}" class="item" style="inset:0;overflow:hidden;z-index:${p.layer}"><div id="${i.id}-move" style="position:absolute;inset:0">${media}</div></div>`);
      const [from, to] = p.move === "zoom-out" ? [p.crop.zoom * 1.1, p.crop.zoom] : [p.crop.zoom, p.crop.zoom * (p.move === "none" ? 1 : 1.1)];
      js.push(`tl.set("#${i.id}",{visibility:"visible"},${n(a.start)});`, `tl.fromTo("#${i.id}-move",{scale:${n(from)}},{scale:${n(to)},duration:${n(a.end - a.start)},ease:"none"},${n(a.start)});`);
      if (!a.last) js.push(`tl.set("#${i.id}",{visibility:"hidden"},${n(a.end)});`);
      return;
    }
    const h = p.shape === "circle" ? p.w : p.w * p.ratio;
    const rim = p.shape === "circle" ? Math.max(6, p.w * 0.022) : 20;
    const [iw, ih] = [p.w - rim * 2, h - rim * 2];
    const z = p.crop.zoom;
    const fit = `width:${n(z * 100)}%;height:${n(z * 100)}%;left:${n(-(z - 1) * p.crop.x * 100)}%;top:${n(-(z - 1) * p.crop.y * 100)}%;object-fit:cover;object-position:${n(p.crop.x * 100)}% ${n(p.crop.y * 100)}%`;
    const media = i.type === "clip"
      ? `<video id="${i.id}-media" src="${asset(p.file)}" data-start="${n(a.start)}" data-duration="${n(a.end - a.start)}" data-media-start="${n(p.from)}" muted playsinline style="${fit}"></video>`
      : `<img id="${i.id}-media" src="${asset(p.file)}" alt="" style="${fit}">`;
    const sheet = p.shape === "circle" ? snipped(p.w, seed + 1) : torn(p.w, h, 13, seed + 1);
    const face = p.shape === "circle" ? "circle(50%)" : torn(iw, ih, 5, seed + 50);
    html.push(`<div id="${i.id}" class="item print" style="${box(i, p.w, h)}"><div class="sheet" style="clip-path:${sheet}"></div><div class="face" style="inset:${n(rim)}px;clip-path:${face}"><div id="${i.id}-move" style="position:absolute;inset:0">${media}</div></div></div>`);
    animate(i, a);
    if (p.move !== "none") {
      const [from, to] = { "zoom-in": ["{scale:1}", "scale:1.14"], "zoom-out": ["{scale:1.14}", "scale:1"], spin: ["{rotation:-5}", "rotation:7"] }[p.move];
      js.push(`tl.fromTo("#${i.id}-move",${from},{${to},duration:${n(a.end - a.start)},ease:"none"},${n(a.start)});`);
    }
  });

  // Ink on cream paper needs nothing behind it. Ink over footage needs a paper strip.
  const footage = [
    ...(t.source.faceless ? [] : shots(t, map, LEAD).filter((s) => s.layout === "full")),
    ...t.tracks.broll.items.filter((i) => i.props.shape === "full").map(life),
  ];
  const strip = (a: { start: number; end: number }, inner: string) =>
    footage.some((f) => f.start < a.end - 0.05 && f.end > a.start + 0.05) ? `<span class="strip">${inner}</span>` : inner;

  t.tracks.graphics.items.forEach((i) => {
    if (i.type === "speaker") return;
    const p = i.props;
    const a = life(i);
    const at = `left:${n(p.x - p.w / 2)}px;top:${n(p.y)}px;width:${n(p.w)}px;z-index:${p.layer}`;
    if (i.type === "title") {
      const text = esc(i.props.text).replace(/\*([^*]+)\*/g, "<b>$1</b>").replaceAll("\n", "<br>");
      html.push(`<div id="${i.id}" dir="auto" class="item serif" style="${at};margin-top:${n(-i.props.size / 2)}px;font-size:${i.props.size}px">${strip(a, text)}</div>`);
    } else if (i.type === "label") {
      html.push(`<div id="${i.id}" class="item" style="${at};height:0"><div dir="auto" class="serif label" style="position:absolute;left:50%;transform:translate(-50%,-50%);font-size:${i.props.size}px">${esc(i.props.text)}</div></div>`);
    } else if (i.type === "count") {
      const { from, to, prefix, suffix, seconds, size } = i.props;
      html.push(`<div id="${i.id}" class="item serif count" style="${at};margin-top:${n(-size / 2)}px;font-size:${size}px">${strip(a, `${esc(prefix)}<span id="${i.id}-n">${from}</span>${esc(suffix)}`)}</div>`);
      js.push(`tl.fromTo("#${i.id}-n",{textContent:${from}},{textContent:${to},duration:${seconds},ease:"power2.out",snap:{textContent:1}},${n(a.start + 0.1)});`);
    } else {
      const size = p.w / i.props.count;
      const cells = Array.from({ length: i.props.count }, (_, k) =>
        `<div id="${i.id}-${k}" class="print" style="position:absolute;left:${n(k * size)}px;top:0;width:${n(size)}px;height:${n(size)}px"><div class="sheet" style="clip-path:circle(50%)"></div><div class="face" style="inset:${n(Math.max(2, size * 0.04))}px;clip-path:circle(50%)"><img src="${asset(i.props.file)}" alt="" style="width:100%;height:100%"></div></div>`);
      html.push(`<div id="${i.id}" class="item" style="${box(i, p.w, size)}">${cells.join("")}</div>`);
      cells.forEach((_, k) => js.push(`tl.fromTo("#${i.id}-${k}",{scale:0},{scale:1,duration:.3,ease:"back.out(2.2)"},${n(a.start + k * i.props.every)});`));
    }
    if (i.type === "row") {
      js.push(`tl.set("#${i.id}",{visibility:"visible",rotation:${p.rotate}},${n(a.start)});`);
      if (!a.last) js.push(`tl.to("#${i.id}",{scale:.86,opacity:0,duration:${LEAVE},ease:"power2.in"},${n(a.end - LEAVE)});`, `tl.set("#${i.id}",{visibility:"hidden"},${n(a.end)});`);
    } else animate(i, a);
  });
  return { html: html.join("\n"), script: js.join("\n") };
}

export const assetName = (file: string) => path.basename(file).replace(/[^\w.-]/g, "_");
