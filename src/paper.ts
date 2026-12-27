import path from "node:path";
import type { Broll, Graphic, Timeline } from "./timeline.ts";
import { at as when, plainTimes, type Piece } from "./reuse.ts";
import { mapRange, sourceToOutput, type TimeMap } from "./timemap.ts";
import { lookOf, type Look, type Tone } from "./look.ts";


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

/** The same, torn along the top only. */
function tornTop(w: number, h: number, depth: number, seed: number): string {
  const edge = torn(w, h, depth, seed).slice(8, -1).split(",").slice(0, Math.max(6, Math.round(w / 16)));
  return `polygon(0px ${edge[0]!.split(" ")[1]},${edge.join(",")},${n(w)}px ${edge.at(-1)!.split(" ")[1]},${n(w)}px ${n(h)}px,0px ${n(h)}px)`;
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

/** Edges of prints: torn paper, or clean rounded corners. */
function edges(look: Look) {
  const clean = look.edges === "clean";
  return {
    clean,
    sheet: (w: number, h: number, seed: number) => (clean ? "inset(0 round 36px)" : torn(w, h, 13, seed)),
    face: (w: number, h: number, seed: number) => (clean ? "inset(0 round 26px)" : torn(w, h, 5, seed)),
    round: (w: number, seed: number) => (clean ? "circle(50%)" : snipped(w, seed)),
    top: (w: number, h: number, depth: number, seed: number) => (clean ? "inset(0 round 48px 48px 0 0)" : tornTop(w, h, depth, seed)),
  };
}

export const paperCss = (look: Look) => {
  const head = look.font === "sans" ? '"TH Latin","TH Arabic",sans-serif' : '"TH Serif","TH Arabic",serif';
  const weight = look.font === "sans" ? 800 : 900;
  const [corner, shade] = look.edges === "clean" ? ["border-radius:.32em;", "0 10px 30px rgba(0,10,20,.22)"] : ["", "0 8px 16px rgba(60,40,15,.25)"];
  return `
body,#root{background:${look.light}}
#ground{position:absolute;inset:0;width:100%;height:100%}
.ground{position:absolute;inset:-2px;visibility:hidden;z-index:0}
.item{position:absolute;visibility:hidden}
.print{filter:drop-shadow(0 10px 14px ${look.edges === "clean" ? "rgba(0,10,20,.3)" : "rgba(60,40,15,.32)"})}
.sheet,.face{position:absolute;overflow:hidden}
.speaker{position:absolute;visibility:hidden}
.cover{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.sheet{inset:0;background:${look.paper}}
.face img,.face video{position:absolute;max-width:none}
.serif{font-family:${head};font-weight:${weight};color:${look.ink};line-height:${look.font === "sans" ? 1.08 : 1};text-align:center;text-wrap:balance}
.serif:dir(ltr){letter-spacing:-.025em}
.serif:dir(rtl){line-height:1.3}
.serif b{font-weight:${weight};color:${look.accent}}
.count{color:${look.accent};white-space:nowrap;font-variant-numeric:tabular-nums lining-nums}
.on-dark{color:${look.paper}}.on-dark b,.on-dark.count{color:${look.accentOnDark}}
.on-bold{color:${look.textOnBold}}.on-bold b{background:${look.textOnBold};color:${look.bold};padding:0 .18em .04em;border-radius:.14em;box-decoration-break:clone;-webkit-box-decoration-break:clone}.on-bold.count{color:${look.textOnBold}}
.strip{display:inline-block;color:${look.ink};background:${look.paper};padding:.14em .38em .22em;${corner}box-shadow:${shade}}
.strip b{color:${look.accent};background:none;padding:0}
.label{background:${look.accent};color:${look.paper};padding:.28em .55em .34em;width:max-content;max-width:900px;white-space:nowrap;${look.edges === "clean" ? "border-radius:.7em" : ""}}
.on-dark .label{background:${look.accentOnDark};color:${look.dark}}
.steps{position:absolute;left:65px;width:950px;visibility:hidden;display:flex;flex-direction:column;align-items:center;gap:16px;z-index:6}
.steps div{display:flex;gap:10px;width:520px}
.steps i{flex:1;height:12px;border-radius:6px;background:currentColor;opacity:.22;overflow:hidden}
.steps i.on{opacity:1}
.steps p{font-size:40px;line-height:1.2}
.phone{position:absolute;inset:0;background:#0b0d10;border-radius:62px;box-shadow:inset 0 0 0 3px #66717c,0 24px 60px rgba(0,8,16,.4)}
.window{position:absolute;inset:0;background:#e6eaee;border-radius:22px;box-shadow:0 24px 60px rgba(0,8,16,.4)}
.window::before{content:"";position:absolute;left:24px;top:20px;width:16px;height:16px;border-radius:50%;background:#b4bcc4;box-shadow:26px 0 #b4bcc4,52px 0 #b4bcc4}
.mark{position:absolute;border-radius:22px;outline:7px solid ${look.accentOnDark};outline-offset:3px;visibility:hidden}
.caption p{font-family:${head};font-weight:${weight};color:${look.ink};-webkit-text-stroke:0;text-shadow:none;background:${look.paper};padding:.22em .5em .3em;line-height:1.12;${corner}box-shadow:${shade}}
`;
};

/** Where the halves of a split screen meet. */
export const SEAM = 932;
/** Height of a cut-out speaker, standing on the bottom edge. */
const CUTOUT = 1500;

/** Seconds for one page to push the other off the screen. It is half way when the first word is said. */
export const PUSH = 0.5;
const TURN = `duration:${PUSH},ease:"power3.inOut"`;

type Add = (piece: Omit<Piece, "code">, draw: () => void) => void;
type Speaker = Extract<Graphic, { type: "speaker" }>;
type Ground = Extract<Graphic, { type: "ground" }>;
type Steps = Extract<Graphic, { type: "steps" }>;
type Placed = Broll | Exclude<Graphic, Speaker | Ground | Steps>;
/** Backgrounds in output time. Where nothing is planned it is light. */
export function grounds(t: Timeline, map: TimeMap, lead = PUSH / 2): { id: string; tone: Tone; source: number; start: number; end: number }[] {
  return t.tracks.graphics.items.filter((i): i is Ground => i.type === "ground").map((i) => ({
    id: i.id, tone: i.props.tone, source: i.start,
    start: i.start <= (t.tracks.words.items[0]?.start ?? 0) ? 0 : Math.max(0, sourceToOutput(map, i.start)! - lead),
    end: i.end >= t.duration - 0.05 ? map.duration : mapRange(map, i).at(-1)!.end - lead,
  })).sort((a, b) => a.start - b.start);
}
export const needsCut = (t: Timeline) => !t.source.faceless && t.tracks.graphics.items.some((i) => i.type === "speaker" && i.props.layout === "cutout");

export interface Scene { html: string; script: string; pieces: Piece[] }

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

function speaker(t: Timeline, map: TimeMap, look: Look, lead: number, html: string[], js: string[], add: Add): void {
  shots(t, map, lead).forEach((s, k) => add({ id: `speaker-${k}`, start: s.start, end: s.end, intro: s.layout === "full" ? 0 : 0.45, outro: 0, footage: true }, () => {
    const id = `speaker-${k}`;
    const [w, h, x, y] = { full: [1080, 1920, 540, 960], card: [970, 1150, 540, 850], corner: [330, 330, 845, 440], split: [1080, 1920 - SEAM, 540, (1920 + SEAM) / 2], cutout: [CUTOUT * s.zoom * 9 / 16, CUTOUT * s.zoom, 540, 1920 - (CUTOUT * s.zoom) / 2] }[s.layout] as [number, number, number, number];
    const edge = edges(look);
    const rim = { full: 0, card: edge.clean ? 10 : 20, corner: 9, split: 0, cutout: 0 }[s.layout];
    // The split photo runs off the screen on three sides; only its top edge is torn paper.
    const lip = s.layout === "split" && !edge.clean ? 18 : 0;
    const [iw, ih] = [w - rim * 2, h - rim * 2 - lip];
    const cut = s.layout === "cutout";
    const wide = s.layout !== "full" && !cut && needsWide(t);
    const aspect = wide ? t.source.width / t.source.height : 9 / 16;
    // Cover the opening, then slide the picture so the chosen point is centred.
    const vw = Math.max(iw, ih * aspect) * (cut ? 1 : s.zoom);
    const vh = vw / aspect;
    const left = Math.min(0, Math.max(iw - vw, iw / 2 - vw * (wide ? t.source.focus.x : 0.5)));
    const top = Math.min(0, Math.max(ih - vh, ih / 2 - vh * s.focusY));
    const video = `<video id="${id}-video" src="${cut ? "base-cut.webm" : wide ? "base-wide.mp4" : "base.mp4"}" data-start="${when(s.start)}" data-duration="${when(s.end - s.start)}" data-media-start="${when(s.start)}" muted playsinline style="position:absolute;max-width:none;width:${n(vw)}px;height:${n(vh)}px;left:${n(left)}px;top:${n(s.layout === "full" && s.zoom === 1 ? 0 : top)}px"></video>`;
    const face = { full: "none", card: edge.face(iw, ih, 90 + k), corner: "circle(50%)", split: edge.top(iw, ih, 6, 90 + k), cutout: "none" }[s.layout];
    const sheet = { full: "", card: edge.sheet(w, h, 70 + k), corner: edge.round(w, 70 + k), split: edge.top(w, h, 13, 70 + k), cutout: "" }[s.layout];
    const box = `left:${x - w / 2}px;top:${y - h / 2}px;width:${w}px;height:${h}px`;
    // The corner circle floats above B-roll; the other layouts sit under it.
    html.push(`<div id="${id}" class="speaker${sheet ? " print" : ""}" style="${box};z-index:${{ full: 0, card: 0, split: 1, corner: 8, cutout: 3 }[s.layout]}">${sheet ? `<div class="sheet" style="clip-path:${sheet}"></div>` : ""}<div class="face" style="inset:${rim + lip}px ${rim}px ${rim}px;clip-path:${face}">${video}</div></div>`);
    js.push(`tl.set("#${id}",{visibility:"visible"},${when(s.start)});`);
    if (s.layout === "card") js.push(`tl.fromTo("#${id}",{scale:1.1,rotation:0},{scale:1,rotation:${k % 2 ? 1.2 : -1.2},duration:.4,ease:"power3.out"},${when(s.start)});`);
    if (s.layout === "corner") js.push(`tl.fromTo("#${id}",{scale:.4},{scale:1,duration:.38,ease:"back.out(1.6)"},${when(s.start)});`);
    if (cut) js.push(`tl.fromTo("#${id}",{y:220},{y:0,duration:.42,ease:"power3.out"},${when(s.start)});`);
    if (s.layout === "split") js.push(`tl.fromTo("#${id}",{y:140},{y:0,duration:.36,ease:"power3.out"},${when(s.start)});`);
    if (s.end < map.duration - 1e-3) js.push(`tl.set("#${id}",{visibility:"hidden"},${when(s.end)});`);
  }));
}

/** Everything between the background and the captions, with its animation, in output time. */
export function paperScene(t: Timeline, map: TimeMap, asset: (file: string) => string): Scene {
  const html: string[] = [];
  const js: string[] = [];
  const pieces: Piece[] = [];
  const add: Add = (piece, draw) => {
    const [a, b] = [html.length, js.length];
    draw();
    pieces.push({ ...piece, code: [...html.slice(a), ...js.slice(b)].join("\n") });
  };
  const LEAD = 0.12; // pictures land a touch before the word they belong to
  const LEAVE = 0.16;

  const look = lookOf(t.tracks.graphics.params);
  const edge = edges(look);
  const back = grounds(t, map);
  /** Backgrounds that push the one before them away. What starts or ends with them moves along. */
  const turns = back.filter((g) => g.start > 0 && back.some((o) => Math.abs(o.end - g.start) < 0.02));
  /** What text placed over this stretch is written on. */
  const tone = (a: { start: number; end: number }) => { const mid = (a.start + a.end) / 2; const g = back.findLast((g) => mid >= g.start && mid < g.end); return g && g.tone !== "light" ? ` on-${g.tone}` : ""; };

  const life = (i: { start: number; end: number; props: object }) => {
    const start = Math.max(0, sourceToOutput(map, i.start)! - LEAD) + ("delay" in i.props ? Number(i.props.delay) : 0);
    const parts = mapRange(map, { start: i.start, end: i.end });
    const last = i.end >= t.duration - 0.05;
    const arrive = "delay" in i.props && i.props.delay ? undefined : turns.find((g) => Math.abs(g.source - i.start) < 1e-3);
    const leave = last ? undefined : turns.find((g) => Math.abs(g.source - i.end) < 1e-3);
    // Brand reels open on a finished picture, not on an empty page.
    const first = edge.clean && i.start <= (t.tracks.words.items[0]?.start ?? 0) && !("delay" in i.props && i.props.delay);
    return { start: first ? 0 : arrive ? arrive.start : start, end: last ? map.duration : leave ? leave.start + PUSH : parts.at(-1)!.end - LEAD, last, first, arrive: Boolean(arrive), leave: Boolean(leave) };
  };
  /** Show and hide something that has no entrance of its own, or that moves with its page. */
  const ride = (id: string, a: ReturnType<typeof life>) => {
    if (a.arrive) js.push(`tl.fromTo("#${id}",{y:1920},{y:0,${TURN}},${when(a.start)});`);
    if (a.leave) js.push(`tl.to("#${id}",{y:-1920,${TURN}},${when(a.end - PUSH)});`);
    if (!a.last) js.push(`tl.set("#${id}",{visibility:"hidden"},${when(a.end)});`);
  };
  const animate = (i: Placed, a: ReturnType<typeof life>) => {
    const el = JSON.stringify(`#${i.id}`);
    const r = i.props.rotate;
    const from = edge.clean ? {
      pop: `{scale:.82,autoAlpha:0}`, rise: `{y:170,autoAlpha:0}`, drop: `{y:-170,autoAlpha:0}`,
      left: `{x:-170,autoAlpha:0}`, right: `{x:170,autoAlpha:0}`, fade: `{autoAlpha:0}`,
    }[i.props.enter] : {
      pop: `{scale:.3,rotation:${r - 14}}`, rise: `{y:620,rotation:${r + 7}}`, drop: `{y:-520,rotation:${r - 9}}`,
      left: `{x:-900,rotation:${r - 10}}`, right: `{x:900,rotation:${r + 10}}`, fade: `{autoAlpha:0,rotation:${r}}`,
    }[i.props.enter];
    const ease = edge.clean ? (i.props.enter === "pop" ? "back.out(1.7)" : "power3.out") : { pop: "back.out(1.9)", rise: "back.out(1.15)", drop: "back.out(1.25)", left: "back.out(1.1)", right: "back.out(1.1)", fade: "power1.out" }[i.props.enter];
    js.push(`tl.set(${el},{visibility:"visible"${edge.clean || a.arrive ? `,rotation:${r}` : ""}},${when(a.start)});`);
    if (!a.arrive && !a.first) js.push(`tl.fromTo(${el},${from},{x:0,y:0,scale:1${edge.clean ? "" : `,rotation:${r}`}${edge.clean || i.props.enter === "fade" ? ",autoAlpha:1" : ""},duration:${i.props.enter === "pop" ? 0.38 : 0.5},ease:"${ease}"},${when(a.start)});`);
    if (a.arrive || a.leave) ride(i.id, { ...a, last: a.last || !a.leave });
    if (!a.last && !a.leave) {
      js.push(`tl.to(${el},{scale:.86,opacity:0,duration:${LEAVE},ease:"power2.in"},${when(a.end - LEAVE)});`);
      js.push(`tl.set(${el},{visibility:"hidden"},${when(a.end)});`);
    }
  };
  const box = (i: Placed, w: number, h: number) => `left:${n(i.props.x - w / 2)}px;top:${n(i.props.y - h / 2)}px;width:${n(w)}px;height:${n(h)}px;z-index:${i.props.layer}`;

  back.forEach((g) => {
    const pushed = turns.some((n) => Math.abs(n.start - g.end) < 0.02);
    const end = Math.min(map.duration, g.end + (pushed ? PUSH : 0));
    add({ id: g.id, start: g.start, end, intro: PUSH, outro: pushed ? PUSH : 0 }, () => {
      const glow = g.tone === "dark" && edge.clean ? `radial-gradient(900px 900px at 88% 12%,${look.accent}66,transparent 70%),radial-gradient(900px 900px at 8% 96%,${look.accentOnDark}2e,transparent 70%),` : "";
      html.push(`<div id="${g.id}" class="ground" style="background:${glow}${look[g.tone]}"></div>`);
      js.push(`tl.set("#${g.id}",{visibility:"visible"},${when(g.start)});`);
      if (g.start > 0) js.push(`tl.fromTo("#${g.id}",{y:1920},{y:0,${TURN}},${when(g.start)});`);
      if (pushed) js.push(`tl.to("#${g.id}",{y:-1920,${TURN}},${when(g.end)});`);
      if (end < map.duration - 1e-3) js.push(`tl.set("#${g.id}",{visibility:"hidden"},${when(end)});`);
    });
  });

  if (!t.source.faceless) speaker(t, map, look, LEAD, html, js, add);

  t.tracks.broll.items.forEach((i, seed) => {
    const p = i.props;
    const a = life(i);
    add({ id: i.id, start: a.start, end: a.end, intro: 0.5, outro: a.leave ? PUSH : a.last || p.shape === "full" || p.shape === "half" ? 0 : LEAVE, moving: i.type === "clip" || p.move !== "none" || Boolean(p.focus || p.mark) }, () => {
    if (p.shape === "full" || p.shape === "half") {
      const z = `style="object-position:${n(p.crop.x * 100)}% ${n(p.crop.y * 100)}%"`;
      const media = i.type === "clip"
        ? `<video id="${i.id}-media" class="cover" src="${asset(p.file)}" data-start="${when(a.start)}" data-duration="${when(a.end - a.start)}" data-media-start="${n(p.from)}" muted playsinline ${z}></video>`
        : `<img id="${i.id}-media" class="cover" src="${asset(p.file)}" alt="" ${z}>`;
      html.push(`<div id="${i.id}" class="item" style="${p.shape === "half" ? `inset:0 0 ${1920 - SEAM - 24}px;z-index:0` : `inset:0;z-index:${p.layer}`};overflow:hidden"><div id="${i.id}-move" style="position:absolute;inset:0">${media}</div></div>`);
      const [from, to] = p.move === "zoom-out" ? [p.crop.zoom * 1.1, p.crop.zoom] : [p.crop.zoom, p.crop.zoom * (p.move === "none" ? 1 : 1.1)];
      js.push(`tl.set("#${i.id}",{visibility:"visible"},${when(a.start)});`, `tl.fromTo("#${i.id}-move",{scale:${n(from)}},{scale:${n(to)},duration:${n(a.end - a.start)},ease:"none"},${when(a.start)});`);
      ride(i.id, a);
      return;
    }
    const device = p.shape === "phone" || p.shape === "window";
    const rim = p.shape === "plain" ? 0 : device ? (p.shape === "phone" ? 18 : 8) : p.shape === "circle" ? Math.max(6, p.w * 0.022) : edge.clean ? 10 : 20;
    const bar = p.shape === "window" ? 48 : 0; // the strip with the three dots
    const h = p.shape === "circle" ? p.w : device ? (p.w - rim * 2) * p.ratio + rim * 2 + bar : p.w * p.ratio;
    const [iw, ih] = [p.w - rim * 2, h - rim * 2 - bar];
    const z = p.crop.zoom;
    const fit = `width:${n(z * 100)}%;height:${n(z * 100)}%;left:${n(-(z - 1) * p.crop.x * 100)}%;top:${n(-(z - 1) * p.crop.y * 100)}%;object-fit:cover;object-position:${n(p.crop.x * 100)}% ${n(p.crop.y * 100)}%`;
    const media = i.type === "clip"
      ? `<video id="${i.id}-media" src="${asset(p.file)}" data-start="${when(a.start)}" data-duration="${when(a.end - a.start)}" data-media-start="${n(p.from)}" muted playsinline style="${fit}"></video>`
      : `<img id="${i.id}-media" src="${asset(p.file)}" alt="" style="${fit}">`;
    const sheet = p.shape === "circle" ? edge.round(p.w, seed + 1) : edge.sheet(p.w, h, seed + 1);
    const face = p.shape === "plain" ? "none" : p.shape === "phone" ? "inset(0 round 46px)" : p.shape === "window" ? "inset(0 round 0 0 16px 16px)" : p.shape === "circle" ? "circle(50%)" : edge.face(iw, ih, seed + 50);
    const under = p.shape === "plain" ? "" : device ? `<div class="${p.shape}"></div>` : `<div class="sheet" style="clip-path:${sheet}"></div>`;
    const mark = p.mark ? `<div id="${i.id}-mark" class="mark" style="left:${n(p.mark.x * 100)}%;top:${n(p.mark.y * 100)}%;width:${n(p.mark.w * 100)}%;height:${n(p.mark.h * 100)}%"></div>` : "";
    html.push(`<div id="${i.id}" class="item${device || p.shape === "plain" ? "" : " print"}" style="${box(i, p.w, h)}${a.leave && p.y + h / 2 > 1920 ? `;clip-path:inset(-200px -200px ${n(p.y + h / 2 - 1920)}px)` : ""}">${under}<div class="face" style="inset:${n(rim + bar)}px ${n(rim)}px ${n(rim)}px;clip-path:${face}"><div id="${i.id}-move" style="position:absolute;inset:0">${media}${mark}</div></div></div>`);
    animate(i, a);
    if (p.focus) {
      // Centre the chosen point, but never show past the edge of the picture.
      const { x, y, zoom, delay } = p.focus;
      const slide = (at: number, size: number) => n(Math.min((zoom - 1) / 2, Math.max(-(zoom - 1) / 2, (0.5 - at) * zoom)) * size);
      js.push(`tl.fromTo("#${i.id}-move",{x:0,y:0,scale:1},{x:${slide(x, iw)},y:${slide(y, ih)},scale:${n(zoom)},duration:.8,ease:"power3.inOut"},${when(a.start + delay)});`);
    }
    if (p.mark) js.push(`tl.set("#${i.id}-mark",{visibility:"visible"},${when(a.start + p.mark.delay)});`, `tl.fromTo("#${i.id}-mark",{scale:1.25,opacity:0},{scale:1,opacity:1,duration:.35,ease:"back.out(1.6)"},${when(a.start + p.mark.delay)});`);
    if (p.move !== "none") {
      const [from, to] = { "zoom-in": ["{scale:1}", "scale:1.14"], "zoom-out": ["{scale:1.14}", "scale:1"], spin: ["{rotation:-5}", "rotation:7"] }[p.move];
      js.push(`tl.fromTo("#${i.id}-move",${from},{${to},duration:${n(a.end - a.start)},ease:"none"},${when(a.start)});`);
    }
    });
  });

  // Ink on cream paper needs nothing behind it. Ink over footage needs a paper strip.
  const footage = [
    ...(t.source.faceless ? [] : shots(t, map, LEAD).filter((s) => s.layout === "full")),
    ...t.tracks.broll.items.filter((i) => i.props.shape === "full" || i.props.shape === "half").map(life),
  ];
  const strip = (a: { start: number; end: number }, inner: string) =>
    footage.some((f) => f.start < a.end - 0.05 && f.end > a.start + 0.05) ? `<span class="strip">${inner}</span>` : inner;

  t.tracks.graphics.items.forEach((i) => {
    if (i.type === "speaker" || i.type === "ground") return;
    if (i.type === "steps") {
      const { now, of, text, y } = i.props;
      const a = life(i);
      add({ id: i.id, start: a.start, end: a.end, intro: 0.5, outro: a.leave ? PUSH : 0 }, () => {
        const bars = Array.from({ length: of }, (_, k) => `<i${k < now ? ' class="on"' : ""}></i>`).join("");
        const words = strip(a, esc(text || `${now} / ${of}`));
        html.push(`<div id="${i.id}" class="steps serif${tone(a)}" style="top:${n(y - 30)}px"><p dir="auto">${words}</p><div>${bars}</div></div>`);
        js.push(`tl.set("#${i.id}",{visibility:"visible"},${when(a.start)});`, `tl.fromTo("#${i.id} i:nth-child(${now})",{scaleX:0,transformOrigin:"0 50%"},{scaleX:1,duration:.45,ease:"power2.out"},${when(a.start)});`);
        ride(i.id, a);
      });
      return;
    }
    const p = i.props;
    const a = life(i);
    const busy = i.type === "count" ? (a.arrive ? PUSH : 0.1) + i.props.seconds : i.type === "row" ? i.props.count * i.props.every + 0.3 : 0.5;
    add({ id: i.id, start: a.start, end: a.end, intro: Math.max(0.5, busy), outro: a.leave ? PUSH : a.last ? 0 : LEAVE }, () => {
    const at = `left:${n(p.x - p.w / 2)}px;top:${n(p.y)}px;width:${n(p.w)}px;z-index:${p.layer}`;
    if (i.type === "title") {
      const text = esc(i.props.text).replace(/\*([^*]+)\*/g, "<b>$1</b>").replaceAll("\n", "<br>");
      html.push(`<div id="${i.id}" dir="auto" class="item serif${tone(a)}" style="${at};margin-top:${n(-i.props.size / 2)}px;font-size:${i.props.size}px">${strip(a, text)}</div>`);
    } else if (i.type === "label") {
      html.push(`<div id="${i.id}" class="item${tone(a)}" style="${at};height:0"><div dir="auto" class="serif label" style="position:absolute;left:50%;transform:translate(-50%,-50%);font-size:${i.props.size}px">${esc(i.props.text)}</div></div>`);
    } else if (i.type === "count") {
      const { from, to, prefix, suffix, seconds, size } = i.props;
      html.push(`<div id="${i.id}" class="item serif${tone(a)} count" style="${at};margin-top:${n(-size / 2)}px;font-size:${size}px">${strip(a, `${esc(prefix)}<span id="${i.id}-n">${from}</span>${esc(suffix)}`)}</div>`);
      js.push(`tl.fromTo("#${i.id}-n",{textContent:${from}},{textContent:${to},duration:${seconds},ease:"power2.out",snap:{textContent:1}},${when(a.start + (a.arrive ? PUSH * 0.8 : 0.1))});`);
    } else {
      const size = p.w / i.props.count;
      const cells = Array.from({ length: i.props.count }, (_, k) =>
        `<div id="${i.id}-${k}" class="print" style="position:absolute;left:${n(k * size)}px;top:0;width:${n(size)}px;height:${n(size)}px"><div class="sheet" style="clip-path:circle(50%)"></div><div class="face" style="inset:${n(Math.max(2, size * 0.04))}px;clip-path:circle(50%)"><img src="${asset(i.props.file)}" alt="" style="width:100%;height:100%"></div></div>`);
      html.push(`<div id="${i.id}" class="item" style="${box(i, p.w, size)}">${cells.join("")}</div>`);
      cells.forEach((_, k) => js.push(`tl.fromTo("#${i.id}-${k}",{scale:0},{scale:1,duration:.3,ease:"back.out(2.2)"},${when(a.start + k * i.props.every)});`));
    }
    if (i.type === "row") {
      js.push(`tl.set("#${i.id}",{visibility:"visible",rotation:${p.rotate}},${when(a.start)});`);
      if (a.arrive || a.leave) ride(i.id, { ...a, last: a.last || !a.leave });
      if (!a.last && !a.leave) js.push(`tl.to("#${i.id}",{scale:.86,opacity:0,duration:${LEAVE},ease:"power2.in"},${when(a.end - LEAVE)});`, `tl.set("#${i.id}",{visibility:"hidden"},${when(a.end)});`);
    } else animate(i, a);
    });
  });
  return { html: plainTimes(html.join("\n")), script: plainTimes(js.join("\n")), pieces };
}

export const assetName = (file: string) => path.basename(file).replace(/[^\w.-]/g, "_");
