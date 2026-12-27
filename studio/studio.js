import { actor, advance, describe, isolate, NAMES, schedule, stateAfter, WORKERS } from "/replay.js";
import { editing } from "/editing.js";
import { storyboard } from "/storyboard.js";
import { LEAD, leadOf, motion, moves, prepare } from "/motion.js";

const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const colour = (w) => `var(--${w ?? "render"})`;
const clock = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;
const calm = matchMedia("(prefers-reduced-motion: reduce)");

let zoom = 1;
let notice = ""; // a short message that keeps the status line for a moment
let P = null; // the project as it is now
let events = [];
let state = stateAfter([], 0);
let live = null;
let assetList = [];
let mode = "finished";
let playing = null; // the replay: { plan, at, index, running, last, before }

let quietly;
function say(text, ms = 6000) {
  notice = text;
  $("#state").textContent = text;
  clearTimeout(quietly);
  quietly = setTimeout(() => { notice = ""; drawState(); }, ms);
}

/* ---------- workers ---------- */

const cards = {};
for (const w of [...WORKERS, "render"]) {
  const status = el("span", { className: "status" }), note = el("p");
  const li = el("li", { className: "worker" }, el("b", { textContent: NAMES[w] }), status, note, el("i"));
  li.style.setProperty("--c", colour(w));
  $("#workers ol").append(li);
  const dot = el("i");
  dot.style.setProperty("--c", colour(w));
  $("#dots").append(dot);
  cards[w] = { li, status, note, dot };
}

const TEXT = { waiting: "Waiting", running: "Working", ready: "Done", stale: "Out of date", failed: "Stopped", empty: "Waiting" };

function drawWorkers() {
  for (const [w, c] of Object.entries(cards)) {
    const s = state.workers[w];
    let status = s.status;
    if (!playing) {
      // The timeline is the truth. The log only adds what is happening this minute.
      const saved = P?.tracks[w]?.status ?? (P?.video ? (P.video.current ? "ready" : "stale") : "empty");
      const quiet = Date.now() - new Date(events.at(-1)?.time ?? 0) > 15 * 60_000;
      status = status === "running" && !quiet ? "running" : status === "failed" && saved !== "ready" ? "failed" : saved;
    }
    const items = P?.tracks[w]?.items.length;
    c.li.className = `worker ${status}${status === "running" && s.progress === null ? " unknown" : ""}`;
    c.status.textContent = status === "running" && !playing && s.since ? `${Math.max(0, Math.round((Date.now() - new Date(s.since)) / 1000))} s` : TEXT[status];
    c.note.textContent = isolate(s.note) || (status === "ready" && items ? `${items} item${items === 1 ? "" : "s"}` : "Nothing yet");
    const away = playing ? 0 : P?.hidden.filter((h) => h.worker === w).length;
    if (away) c.note.textContent = `${items} placed, ${away} hidden with cut words`;
    c.li.title = c.note.textContent;
    c.dot.className = status;
    c.li.style.setProperty("--p", status === "running" && s.progress && P ? s.progress / P.duration : status === "ready" || status === "stale" ? 1 : 0);
  }
}

/* ---------- timeline ---------- */

const lanes = {};
$("#rows").append(...WORKERS.map((w) => {
  const inner = el("div", { className: "in" });
  const lane = el("div", { className: w === "cutter" ? "lane over" : "lane" }, inner);
  lane.style.setProperty("--c", colour(w));
  const name = el("div", { textContent: NAMES[w] });
  name.style.setProperty("--c", colour(w));
  $("#names").append(name);
  lanes[w] = { lane, inner, name, strips: [] };
  return lane;
}));
const goneLayer = el("div");
$("#rows").append(goneLayer);

/** Words are drawn as phrases: single words would be slivers. */
function pieces(w, items) {
  if (w !== "words") return items.map((i) => ({ start: i.start, end: i.end, label: label(w, i), item: i }));
  const out = [];
  for (const i of items) {
    const last = out.at(-1);
    if (last && i.start - last.end < 0.25 && last.end - last.start < 6) { last.end = i.end; last.label += ` ${i.props.text}`; }
    else out.push({ start: i.start, end: i.end, label: i.props.text, item: i });
  }
  return out;
}

function label(w, i) {
  const p = i.props;
  if (w === "captions") return p.words.map((x) => x.text).join(" ");
  if (w === "checker") return `${NAMES[p.worker] ?? p.worker}: ${p.problem}`;
  if (w === "voice") return `Cleaned voice, ${p.lufs} LUFS`;
  if (w === "colour") return `One grade: gamma ${p.gamma}, contrast ${p.contrast}, saturation ${p.saturation}`;
  if (w === "cutter") return `${p.by === "user" ? "Your cut" : `Cut: ${String(p.reason).replaceAll("-", " ")}`}, ${(i.end - i.start).toFixed(1)} s`;
  if (i.type === "ground") return `Background: ${p.tone}`;
  if (i.type === "steps") return `Step ${p.now} of ${p.of}`;
  if (i.type === "speaker") return `Speaker: ${{ full: "full frame", card: "torn print", corner: "circle", split: "lower half", cutout: "cut out" }[p.layout]}`;
  if (i.type === "count") return `${p.prefix}${p.from} to ${p.to}${p.suffix}`;
  return (p.text ?? p.file ?? i.type).replaceAll("*", "").replaceAll("\n", " ");
}

function drawTimeline() {
  const share = (t) => `${(t / P.duration) * 100}%`;
  for (const w of WORKERS) {
    const L = lanes[w];
    const list = pieces(w, P.tracks[w].items);
    // Items that overlap share the height of the lane.
    const ends = [];
    const rows = list.map((p) => { let r = ends.findIndex((e) => e <= p.start + 0.01); if (r < 0) r = ends.length; ends[r] = p.end; return r; });
    const deep = Math.max(1, ends.length);
    const wide = $("#rows").clientWidth;
    // A crowded lane grows, so its strips can still be read.
    const tall = deep === 1 ? 1 : Math.min(1.8, deep * 0.68);
    for (const n of [L.lane, L.name]) n.style.setProperty("--tall", tall);
    const roomy = tall / deep > 0.6;
    L.strips = list.map((p, i) => {
      const px = ((p.end - p.start) / P.duration) * wide;
      const s = el("div", { className: `strip${px < 26 || !roomy ? " thin" : ""}`, title: p.label, dir: "auto" });
      if (px >= 26 && roomy) s.append(el("bdi", { textContent: p.label }));
      const top = (rows[i] / deep) * 100;
      s.style.cssText = `left:${share(p.start)};width:max(3px,${share(p.end - p.start)});top:calc(${top}% + 2px);height:calc(${100 / deep}% - 3px)`;
      s.dataset.what = `${NAMES[w]}, ${clock(p.start)} to ${clock(p.end)}: ${isolate(p.label)}`;
      return Object.assign(p, { node: s });
    });
    L.inner.replaceChildren(...L.strips.map((s) => s.node));
  }
  goneLayer.replaceChildren(...P.tracks.cutter.items.map((c) => { const g = el("div", { className: "gone" }); g.style.cssText = `left:${share(c.start)};width:${share(c.end - c.start)}`; g.dataset.start = c.start; g.dataset.end = c.end; return g; }));
  const step = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find((s) => (s / P.duration) * $("#rows").clientWidth > 60) ?? 1200;
  $("#ruler").replaceChildren(...Array.from({ length: Math.ceil(P.duration / step) }, (_, i) => { const m = el("span", { textContent: `${Math.floor((i * step) / 60)}:${String((i * step) % 60).padStart(2, "0")}` }); m.style.left = share(i * step); return m; }));
  $("#track").setAttribute("aria-valuemax", P.duration.toFixed(1));
  drawWave();
  reveal();
}

let wave = null;
function drawWave() {
  if (!wave || !P.tracks.voice.items.length) return;
  const x = wave.length > 3000 ? 1 : 2;
  const c = el("canvas", { width: wave.length * x, height: 48 });
  const g = c.getContext("2d");
  g.fillStyle = "#130a33";
  const top = Math.max(0.05, ...wave);
  wave.forEach((v, i) => { const h = Math.max(1, (v / top) * 38); g.fillRect(i * x, 24 - h / 2, x === 1 ? 1 : 1.3, h); });
  lanes.voice.strips[0]?.node.replaceChildren(c);
}

/** Show only what existed at this point of the replay. */
function reveal() {
  for (const w of WORKERS) {
    const s = state.workers[w];
    const all = !playing || s.shown === "all";
    const seen = (p) => all || (s.shown === "some" && s.ranges.some(([a, b]) => p.start >= a - 0.05 && p.start < b + 0.05));
    for (const p of lanes[w].strips) p.node.classList.toggle("off", !seen(p));
    lanes[w].lane.classList.toggle("stale", playing ? s.status === "stale" : P?.tracks[w].status === "stale");
  }
  const c = state.workers.cutter;
  for (const g of goneLayer.children) g.hidden = Boolean(playing) && c.shown !== "all" && !c.ranges.some(([a, b]) => Math.abs(a - g.dataset.start) < 0.05 && Math.abs(b - g.dataset.end) < 0.05);
}

/* ---------- hands ---------- */

const HAND = `<svg viewBox="0 0 26 30"><path d="M5.2 3.6c0-3 4-3 4.2 0l.7 8.2 1-.1c.2-2.300 3.200-2.300 3.500-.1l.1.600c.5-1.900 3.100-1.800 3.400.200l.1.800c.7-1.500 2.900-1.200 3.200.600l.9 5.300c.4 2.700-.300 4.300-1.500 5.900l-9.800 1.600c-2.900-1.700-5.500-4.800-7.900-8.500-1.300-2.100 1-3.900 2.700-2.300l1.200 1.200z" fill="FILL" stroke="#10241f" stroke-width="1.500" stroke-linejoin="round"/><path d="m11.500 26.300 9.300-1.600.7 3.800-9.300 1.500z" fill="#fbf0d9" stroke="#10241f" stroke-width="1.200"/></svg>`;
const FILL = { words: "#e4defc", voice: "#7d8bff", cutter: "#ff5b2e", colour: "#f04fe0", broll: "#a4e635", captions: "#ffb02e", graphics: "#ff3f74", music: "#7de8c3", checker: "#d98a55" };
const hands = {};
for (const w of WORKERS) {
  const h = el("div", { className: "hand parked" });
  h.innerHTML = HAND.replace("FILL", FILL[w]);
  h.append(el("span", { textContent: NAMES[w] }));
  h.style.setProperty("--c", colour(w));
  $("#hands").append(h);
  hands[w] = { node: h, timers: [] };
}

function put(w, x, y, ms, sweep = false) {
  const h = hands[w].node;
  h.classList.toggle("sweep", sweep);
  h.classList.toggle("flip", x > innerWidth - 110);
  h.style.setProperty("--t", `${calm.matches ? 0 : ms}ms`);
  h.style.transform = `translate(${x}px,${y}px)`;
}
function park(w, ms = 450) {
  const r = cards[w].li.getBoundingClientRect();
  hands[w].node.classList.add("parked");
  put(w, r.right - 14, r.top + r.height / 2 - 9, ms);
}
const parkAll = (ms = 0) => WORKERS.forEach((w) => { hands[w].timers.forEach(clearTimeout); hands[w].timers = []; park(w, ms); });

/** Send a worker's hand through some places, then home. */
function send(w, stops, rest = 900) {
  const h = hands[w];
  if (!h) return;
  acted = Date.now();
  h.timers.forEach(clearTimeout);
  h.timers = [];
  h.node.classList.remove("parked");
  let at = 0;
  for (const s of stops) {
    h.timers.push(setTimeout(() => { put(w, s.x, s.y, s.ms, s.sweep); s.then?.(); }, at));
    at += s.ms;
  }
  h.timers.push(setTimeout(() => park(w), at + rest));
}
/** While the finished reel plays, every worker points at what it made. */
let pointing = false;
const spot = {}; // the item each hand was last sent to
function point(t) {
  const on = mode === "finished" && P.video?.current && !video.paused && !playing && !calm.matches && Date.now() - acted > 2500;
  if (!on) { if (pointing) { pointing = false; for (const w of WORKERS) { delete spot[w]; park(w); } } return; }
  pointing = true;
  const s = $("#screen").getBoundingClientRect();
  const over = (w, key, x, y) => {
    if (spot[w] === key) return;
    spot[w] = key;
    hands[w].node.classList.remove("parked");
    put(w, s.left + Math.min(0.93, Math.max(0.05, x / 1080)) * s.width, s.top + Math.min(0.94, Math.max(0.04, y / 1920)) * s.height, 340);
  };
  const now = (w) => P.tracks[w].items.filter((i) => i.props.x !== undefined && t >= i.start - LEAD + (i.props.delay ?? 0) && t < i.end).at(-1);
  for (const w of ["broll", "graphics"]) {
    const i = now(w);
    if (i) over(w, i.id, i.props.x + (w === "broll" ? 0.36 : 0.3) * i.props.w, i.props.y + (w === "broll" ? 90 : 40));
    else if (spot[w]) { delete spot[w]; park(w); }
  }
  const c = P.tracks.captions.items.find((c) => t >= c.start && t < c.end);
  if (c) over("captions", c.id, 700, 1235);
  for (const w of ["words", "voice", "colour", "cutter", "music"]) {
    if (!P.tracks[w].items.length) continue;
    const p = inLane(w, t);
    hands[w].node.classList.remove("parked");
    put(w, p.x + 2, p.y - 6, 0);
  }
}
let acted = 0; // when a hand last acted out an event

const inLane = (w, t) => { const r = lanes[w].lane.getBoundingClientRect(), v = $("#scroller").getBoundingClientRect(); return { x: Math.min(v.right, Math.max(v.left, r.left + (t / P.duration) * r.width)), y: r.top + r.height * 0.55 }; };
const onCard = (w) => { const r = cards[w].li.getBoundingClientRect(); return { x: r.left + r.width * 0.45, y: r.top + r.height * 0.5 }; };

/** Act one event out. */
function act(e, show) {
  const w = actor(e), d = e.detail ?? {};
  const go = Math.min(320, show * 0.45), work = Math.max(80, show - go);
  if (!P || !w) return;
  if (w === "render") return;
  switch (e.action) {
    case "start": send(w, [{ ...onCard(w), ms: go }]); break;
    case "transcribe": case "cut": case "hand-edit": send(w, [{ ...inLane(w, d.start ?? 0), ms: go }, { ...inLane(w, d.end ?? 0), ms: work, sweep: true }]); break;
    case "write-track": {
      const list = lanes[w].strips;
      if (!list.length) { send(w, [{ ...inLane(w, 0), ms: go }]); break; }
      const pick = !$("#assets").hidden && list.map((p) => p.item.props.file).find(Boolean);
      const tile = pick && [...$("#assets").children].find((x) => x.dataset.file === pick)?.getBoundingClientRect();
      const first = Math.min(...list.map((p) => p.start)), last = Math.max(...list.map((p) => p.end));
      const L = lanes[w].lane;
      if (state.workers[w].ranges.length === 0 && !calm.matches) {
        L.style.setProperty("--d", `${work}ms`);
        L.classList.remove("wiping"); void L.offsetWidth;
        setTimeout(() => L.classList.add("wiping"), 0);
        setTimeout(() => L.classList.remove("wiping"), work + 60);
      }
      send(w, [...(tile ? [{ x: tile.left + tile.width / 2, y: tile.top + tile.height / 2, ms: go }] : []), { ...inLane(w, first), ms: tile ? go : Math.min(go, 120) }, { ...inLane(w, last), ms: work, sweep: true }]);
      break;
    }
    case "finding": {
      const own = lanes[e.target] ? e.target : "checker";
      const f = P.tracks.checker.items.find((x) => x.id === d.id && x.props.problem === d.problem);
      send("checker", [{ ...inLane(own, d.start ?? f?.start ?? P.duration / 2), ms: go }]);
      break;
    }
    case "send-fix": if (cards[e.target]) send("checker", [{ ...onCard(e.target), ms: go }]); break;
  }
}

/* ---------- log ---------- */

const KEEP = 600;
function logLine(e, i) {
  const time = new Date(e.time);
  const li = el("li", { className: ["error", "fail", "warning"].includes(e.action) ? "bad" : "" }, el("time", { textContent: Number.isNaN(+time) ? "" : time.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }) }), el("span", { textContent: isolate(describe(e)) }));
  li.style.setProperty("--c", colour(actor(e)));
  li.dataset.i = i;
  return li;
}
function drawLog() {
  const from = Math.max(0, events.length - KEEP);
  $("#log").replaceChildren(...events.slice(from).map((e, k) => logLine(e, from + k)));
  if (!events.length) $("#log").append(el("li", { textContent: "Nothing has happened yet." }));
  $("#log").scrollTop = $("#log").scrollHeight;
}
function markLog(n) {
  const box = $("#log");
  let now = null;
  for (const li of box.children) {
    const i = Number(li.dataset.i);
    li.classList.toggle("later", playing !== null && i >= n);
    li.classList.toggle("now", playing !== null && i === n - 1);
    if (i === n - 1) now = li;
  }
  if (now) box.scrollTop = now.offsetTop - box.offsetTop - box.clientHeight * 0.6;
}

/* ---------- assets ---------- */

function drawAssets() {
  const used = new Map();
  for (const w of ["broll", "graphics", "music"]) for (const i of P?.tracks[w].items ?? []) if (i.props.file) used.set(i.props.file, w);
  const url = (kind, f) => `/${kind}/${f.split("/").map(encodeURIComponent).join("/")}`;
  $("#assets").replaceChildren(...[...assetList].sort((a, b) => used.has(b.file) - used.has(a.file)).map((a) => {
    const w = used.get(a.file);
    const pic = a.kind === "sound"
      ? el("div", { className: "thumb", textContent: "Sound" })
      : el("img", { className: "thumb", src: url("thumb", a.file), alt: "", loading: "lazy" });
    const li = el("li", { className: w ? "used" : "", title: a.file }, pic, el("b", { textContent: a.file.split("/").at(-1) }), el("span", { className: "quiet", textContent: w ? `Used by ${NAMES[w]}` : `${a.kind[0].toUpperCase()}${a.kind.slice(1)}, ${a.size}` }));
    if (!a.licensed) li.append(el("div", { className: "warn", textContent: "No source listed" }));
    li.style.setProperty("--c", colour(w));
    li.dataset.file = a.file;
    return li;
  }));
  if (!assetList.length) $("#assets").append(el("li", { className: "empty quiet", textContent: "Put images, clips and music in the assets folder. They will show up here." }));
}

const TABS = ["assets", "text", "board"];
function tab(name) {
  for (const t of TABS) {
    $(`#tab-${t}`).setAttribute("aria-selected", t === name);
    $(`#tab-${t}`).tabIndex = t === name ? 0 : -1;
    $(`#${t}`).hidden = t !== name;
  }
}
for (const t of TABS) {
  $(`#tab-${t}`).onclick = () => tab(t);
  $(`#tab-${t}`).onkeydown = (e) => { if (e.key === "ArrowLeft" || e.key === "ArrowRight") { const o = TABS[(TABS.indexOf(t) + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length]; tab(o); $(`#tab-${o}`).focus(); } };
}

/* ---------- preview ---------- */

const video = $("#video");
/** Finished video time to source time, and back. A cut moment goes to what follows it. */
const toSource = (o) => { let left = o; for (const s of P.output.segments) { if (left <= s.to - s.from) return s.from + left; left -= s.to - s.from; } return P.output.segments.at(-1)?.to ?? 0; };
const toOutput = (t) => { let out = 0; for (const s of P.output.segments) { if (t < s.from) return out; if (t < s.to) return out + t - s.from; out += s.to - s.from; } return out; };
const sourceTime = () => (mode === "finished" ? toSource(video.currentTime) : video.currentTime);

let wanted = null;
function setMode(next, keep = true) {
  if (!P) return;
  const at = keep && video.src ? sourceTime() : 0;
  mode = next === "finished" && !P.video ? "quick" : next;
  const base = `/api/project/${encodeURIComponent(P.name)}`;
  const src = mode === "finished" ? `${base}/output?v=${P.video.version}` : `${base}/source`;
  document.querySelectorAll("[data-mode]").forEach((b) => { b.setAttribute("aria-pressed", b.dataset.mode === mode); if (b.dataset.mode === "finished") b.disabled = !P.video; });
  $("#note").textContent = mode === "quick"
    ? P.source.faceless ? (P.storyboard ? "The storyboard, with the voice. Render to see it move." : "Captions only. This reel has no camera footage.") : "Cuts and captions only. No colour, pictures or music."
    : P.video.current ? "" : "This video is older than the edit. Render again to update it.";
  const blank = mode === "quick" && !P.source.found ? "The original clip has been moved or deleted." : "";
  $("#blank").hidden = !blank;
  $("#blank").textContent = blank;
  video.style.objectPosition = `${P.source.focus.x * 100}% ${P.source.focus.y * 100}%`;
  if (video.dataset.src !== src) {
    const was = !video.paused;
    video.dataset.src = src;
    video.src = src;
    wanted = mode === "finished" ? toOutput(at) : at;
    if (was) video.play().catch(() => {});
  }
}
video.addEventListener("loadedmetadata", () => { if (wanted !== null) video.currentTime = wanted; wanted = null; });
video.addEventListener("error", () => { if (!video.dataset.src) return; $("#blank").hidden = false; $("#blank").textContent = mode === "quick" ? "This browser cannot play the original clip. Use the finished video." : "The video could not be played."; });
// Changing the video can swallow its pause event, so the button is checked every frame instead.
let shownPaused = true;
const drawPlay = () => { if (video.paused === shownPaused) return; shownPaused = video.paused; $("#play").classList.toggle("playing", !shownPaused); $("#play").setAttribute("aria-label", shownPaused ? "Play" : "Pause"); };
const toggle = () => { if (!video.paused) return video.pause(); if (!playing) video.muted = false; video.play().catch(() => {}); };
$("#play").onclick = toggle;
document.querySelectorAll("[data-mode]").forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));

const seek = (t) => { const s = Math.min(P.duration - 0.05, Math.max(0, t)); video.currentTime = mode === "finished" ? toOutput(s) : s; };

let captionShown = null;
let stillShown;
let chosenItem = null; // picked on the timeline, so its movement stays in view
const move = motion({ $, el });
function drawFrame() {
  requestAnimationFrame(drawFrame);
  drawPlay();
  if (playing?.running) stepReplay();
  if (!P) return;
  const t = sourceTime();
  const cutting = mode === "quick" && (!playing || state.workers.cutter.shown === "all");
  if (cutting && !video.paused) {
    const c = P.tracks.cutter.items.find((c) => t >= c.start && t < c.end - 0.03);
    if (c) { if (c.end >= P.duration - 0.1) video.pause(); else video.currentTime = c.end; }
  }
  $("#playhead").hidden = mode === "finished" && !P.video?.current; // an older video does not match these cuts
  if (zoom > 1 && !video.paused) { const s = $("#scroller"), x = (t / P.duration) * s.scrollWidth; if (x < s.scrollLeft || x > s.scrollLeft + s.clientWidth) s.scrollLeft = x - s.clientWidth * 0.15; }
  if (!playing) hand.follow(t);
  point(t);
  const chosen = chosenItem ?? ["graphics", "broll"].flatMap((w) => P.tracks[w].items).filter((i) => moves(i) && toOutput(i.start) - leadOf(i) + (i.props.delay ?? 0) <= toOutput(t) && t < i.end).sort((a, b) => a.start + (a.props.delay ?? 0) - b.start - (b.props.delay ?? 0)).at(-1);
  move.draw(chosen, chosen ? toOutput(t) - toOutput(chosen.start) + leadOf(chosen) - (chosen.props.delay ?? 0) : 0, chosen ? label(P.tracks.broll.items.includes(chosen) ? "broll" : "graphics", chosen).split("/").at(-1) : "");
  const frame = `${Math.round((mode === "finished" ? video.currentTime : toOutput(t)) * P.fps)} of ${Math.round(P.output.duration * P.fps)}`;
  if ($("#frame").textContent !== frame) $("#frame").textContent = frame;
  $("#playhead").style.left = `${(t / P.duration) * 100}%`;
  $("#track").setAttribute("aria-valuenow", t.toFixed(1));
  $("#track").setAttribute("aria-valuetext", clock(t));
  $("#clock").textContent = `${clock(mode === "finished" ? video.currentTime : t)} / ${clock(mode === "finished" ? P.output.duration : P.duration)}`;
  // Without footage there is nothing to film, so the stills stand in for it. They already show the captions.
  const still = mode === "quick" && P.source.faceless && P.storyboard && (!playing || state.workers.graphics.shown === "all") ? P.storyboard.scenes.findLast((s) => s.start <= toOutput(t) + 0.02) ?? P.storyboard.scenes[0] : null;
  if (still?.look !== stillShown) {
    stillShown = still?.look;
    $("#scene").hidden = !still;
    if (still) $("#scene").src = `/api/project/${encodeURIComponent(P.name)}/still/${still.look}`;
  }
  const on = mode === "quick" && !still && (!playing || state.workers.captions.shown === "all");
  const cap = on ? P.tracks.captions.items.find((c) => t >= c.start && t < c.end) : null;
  if (cap !== captionShown) {
    captionShown = cap;
    const box = $("#caption");
    box.hidden = !cap;
    if (cap) {
      const line = el("span", { dir: cap.props.dir });
      cap.props.words.forEach((w, i) => line.append(i ? " " : "", i === cap.props.key ? el("em", { textContent: w.text }) : w.text));
      box.replaceChildren(line);
      box.dir = cap.props.dir;
    }
  }
}

/* ---------- replay ---------- */

function stepReplay() {
  const now = performance.now();
  // A hidden tab stops the frames; do not jump ahead when it returns.
  playing.at += Math.min(120, now - playing.last);
  playing.last = now;
  const { steps, length } = playing.plan;
  let moved = false;
  while (playing.index < events.length && steps[playing.index].at <= playing.at) {
    const e = events[playing.index];
    advance(state, e);
    playing.index++;
    moved = true;
    act(e, steps[playing.index - 1].show);
    if (e.worker === "render" && e.action === "finish" && P.video && playing.index > events.findLastIndex((x) => x.action === "finish")) { setMode("finished", false); video.play().catch(() => {}); playing.finale = true; }
  }
  if (moved) drawReplay();
  if (playing.at >= length + 1200) leaveReplay(playing.finale);
}

function drawReplay() {
  reveal();
  drawWorkers();
  markLog(playing.index);
  $("#scrub-input").value = playing.index;
  $("#scrub-text").textContent = `${playing.index} of ${events.length} actions`;
  $("#replay-text").textContent = playing.running ? "Pause replay" : "Continue replay";
  if (!notice) $("#state").textContent = playing.running ? "Replaying how this reel was made" : "Replay paused";
}

function enterReplay() {
  if (!P || !events.length) return;
  playing = { plan: schedule(events), at: 0, index: 0, running: true, last: performance.now(), before: { mode, at: sourceTime() } };
  state = stateAfter(events, 0);
  $("#scrub").hidden = $("#stop").hidden = false;
  $("#scrub-input").max = events.length;
  $("#detail").hidden = $("#cut-tools").hidden = $("#edit-tools").hidden = true;
  hand.chooseNone();
  parkAll(300);
  video.muted = true;
  setMode("quick", false);
  if (video.readyState) video.currentTime = 0;
  video.play().catch(() => {});
  drawReplay();
}
/** After the last action the finished video plays on, silent until the person presses play. */
function leaveReplay(playOn = false) {
  if (!playing) return;
  const { before } = playing;
  playing = null;
  state = stateAfter(events, events.length);
  $("#scrub").hidden = $("#stop").hidden = true;
  $("#detail").hidden = $("#cut-tools").hidden = $("#edit-tools").hidden = false;
  $("#replay-text").textContent = "Replay the edit";
  if (!playOn) {
    video.pause();
    video.muted = false;
    setMode(before.mode, false);
    if (video.readyState) seek(before.at); else wanted = mode === "finished" ? toOutput(before.at) : before.at;
  }
  parkAll(400);
  reveal();
  drawWorkers();
  drawState();
  markLog(events.length);
}
function toggleReplay() {
  if (!playing) return enterReplay();
  playing.running = !playing.running;
  playing.last = performance.now();
  if (playing.running) video.play().catch(() => {}); else video.pause();
  drawReplay();
}
function jump(n) {
  if (!playing) { enterReplay(); toggleReplay(); }
  playing.index = n;
  playing.finale = false;
  playing.at = playing.plan.steps[n]?.at ?? playing.plan.length;
  state = stateAfter(events, n);
  parkAll(200);
  if (n) act(events[n - 1], 400);
  drawReplay();
}
$("#replay").onclick = toggleReplay;
$("#stop").onclick = () => leaveReplay();
$("#scrub-input").oninput = (e) => jump(Number(e.target.value));
$("#log").onclick = (e) => { const li = e.target.closest("[data-i]"); if (li) jump(Number(li.dataset.i) + 1); };

/* ---------- timeline input ---------- */

const at = (e) => { const r = $("#rows").getBoundingClientRect(); return ((e.clientX - r.left) / r.width) * P.duration; };
$("#track").onpointerdown = (e) => {
  if (!P || e.button) return;
  hand.chooseNone();
  document.querySelector(".strip.picked")?.classList.remove("picked");
  const strip = e.target.closest(".strip");
  if (!playing && e.target.closest(".lane") === lanes.cutter.lane) {
    seek(at(e));
    const cut = lanes.cutter.strips.find((s) => s.node === strip)?.item;
    if (cut) hand.chooseCut(cut); else hand.begin(e);
    return;
  }
  $("#track").setPointerCapture(e.pointerId);
  strip?.classList.add("picked");
  const it = ["broll", "graphics"].flatMap((w) => lanes[w].strips).find((s) => s.node === strip)?.item;
  chosenItem = moves(it) ? it : null;
  $("#detail").textContent = strip?.dataset.what ?? "Click a strip to see what it is.";
  $("#detail").title = $("#detail").textContent;
  seek(at(e));
};
$("#track").onpointermove = (e) => { if (P && e.buttons & 1 && $("#track").hasPointerCapture(e.pointerId)) seek(at(e)); };
$("#track").ondblclick = (e) => { const cut = lanes.cutter.strips.find((s) => s.node === e.target.closest(".strip"))?.item; if (cut) setZoom(P.duration / (cut.end - cut.start + 5), (cut.start + cut.end) / 2); };

/** Zoom the timeline and keep one moment where it is. */
function setZoom(to, t = sourceTime()) {
  if (!P) return;
  const s = $("#scroller"), x = (t / P.duration) * s.scrollWidth - s.scrollLeft;
  const inView = x >= 0 && x <= s.clientWidth ? x : s.clientWidth / 2;
  zoom = Math.min(Math.max(1, P.duration / 3), Math.max(1, to));
  $("#track").style.width = `${zoom * 100}%`;
  $("#zoom-out").disabled = zoom === 1;
  drawTimeline();
  hand.draw();
  s.scrollLeft = (t / P.duration) * s.scrollWidth - inView;
}
$("#zoom-in").onclick = () => setZoom(zoom * 1.8);
$("#zoom-out").onclick = () => setZoom(zoom / 1.8 < 1.1 ? 1 : zoom / 1.8);
$("#scroller").addEventListener("wheel", (e) => { if (!e.ctrlKey || !P || hand.busy()) return; e.preventDefault(); setZoom(zoom * Math.exp(-e.deltaY / 300), at(e)); }, { passive: false });

const hand = editing({
  $, el, clock, isolate, say, apply: applyProject,
  project: () => P,
  leaveReplay: () => { if (playing) leaveReplay(); },
  seek: (t, exact) => { if (exact && mode !== "quick") setMode("quick"); if (!(exact && video.seeking)) seek(t); },
  playFrom: (t) => { setMode("quick"); video.muted = false; if (video.readyState) video.currentTime = t; else wanted = t; video.play().catch(() => {}); },
  cutLane: () => lanes.cutter.lane, rows: $("#rows"),
});

const board = storyboard({ $, el, clock, say, apply: applyProject, project: () => P, seek: (t) => { if (!playing) seek(t); } });

$("#track").onkeydown = (e) => {
  const by = { ArrowLeft: -1, ArrowRight: 1, PageDown: -5, PageUp: 5, Home: -1e6, End: 1e6 }[e.key];
  if (!by || !P) return;
  e.preventDefault();
  // Step in finished time, or a step back into a cut would never leave it.
  if (mode === "finished") video.currentTime = Math.min(P.output.duration - 0.05, Math.max(0, video.currentTime + by));
  else seek(sourceTime() + by);
};

/* ---------- keys and full screen ---------- */

const full = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen())
  .catch(() => say("Full screen is blocked here. Open this address in your own browser."));
$("#full").onclick = full;
document.addEventListener("fullscreenchange", () => { $("#full").firstChild.textContent = document.fullscreenElement ? "Leave full screen " : "Full screen "; });
let byMouse = false;
document.addEventListener("pointerdown", () => (byMouse = true), true);
// After a mouse click, give Space back to the replay instead of the button just clicked.
document.addEventListener("click", (e) => { if (byMouse) e.target.closest("button")?.blur(); byMouse = false; });
document.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === "f" || e.key === "F") { if (!e.target.closest("select,textarea,input:not([type=range])")) { e.preventDefault(); full(); } }
  else if (e.key === " " && !e.target.closest("button,a,select,textarea,input:not([type=range])")) { e.preventDefault(); if (!e.repeat) toggleReplay(); }
  else if (e.key === "Escape" && playing && !document.fullscreenElement) leaveReplay();
});

/* ---------- data ---------- */

function drawState() {
  if (!P || playing || notice) return;
  const busy = Object.entries(cards).filter(([, c]) => c.li.classList.contains("running")).map(([w]) => NAMES[w]);
  const old = WORKERS.filter((w) => w !== "checker" && P.tracks[w].status === "stale").map((w) => NAMES[w]);
  $("#state").textContent = !P.tracks.words.items.length && !busy.length ? "Not started" : busy.length ? `${busy.join(", ")} working now`
    : old.length ? `Out of date: ${old.join(", ")}`
    : !P.video ? "Not rendered yet"
    : P.video.current ? `Finished, ${clock(P.output.duration)} from ${clock(P.duration)} of footage` : "Edited since the last render. Render again to see it finished";
}

function applyProject(next) {
  const first = !P, edited = P && P.version !== next.version;
  P = next;
  prepare(P);
  chosenItem = null;
  $("#swatches").replaceChildren(...[["Light", P.look.light], ["Dark", P.look.dark], ["Bold", P.look.bold], ["Accent", P.look.accent]].map(([name, c]) => { const i = el("i"); i.style.setProperty("--c", c); return el("div", { title: c }, i, name); }));
  $("#export").hidden = !P.video;
  if (P.video) { $("#export").href = `/api/project/${encodeURIComponent(P.name)}/output?v=${P.video.version}`; $("#export").download = `${P.name}.mp4`; }
  drawTimeline();
  if (first) setMode(P.video && (P.video.current || P.source.faceless) ? "finished" : "quick", false);
  else if (!playing) setMode(edited && !P.video?.current ? "quick" : mode);
  hand.draw();
  board.draw();
  drawOpenings();
  drawWorkers();
  drawState();
}

/** The same reel with other beginnings. They open on their own page: their times do not match this timeline. */
function drawOpenings() {
  $("#openings").hidden = !P.openings.length;
  $("#openings").replaceChildren("Other openings:", ...P.openings.map((o) => el("a", { href: `/api/project/${encodeURIComponent(P.name)}/hook/${encodeURIComponent(o.name)}?v=${o.version}`, target: "_blank", textContent: o.name.startsWith(`${P.name}-`) ? o.name.slice(P.name.length + 1) : o.name })));
}

function connect(name) {
  live?.close();
  if (playing) leaveReplay();
  P = null; chosenItem = null; wave = null; zoom = 1; $("#track").style.width = ""; hand.clear(); events = []; state = stateAfter([], 0);
  video.pause(); video.removeAttribute("src"); delete video.dataset.src; video.load();
  $("#state").textContent = "Opening";
  live = new EventSource(`/api/project/${encodeURIComponent(name)}/live`);
  const mine = live;
  let voice = null;
  live.addEventListener("project", (m) => {
    const first = !P;
    const next = JSON.parse(m.data);
    // Our own change is already here, and must not interrupt a drag or typing.
    if (P?.version === next.version && hand.busy()) return;
    applyProject(next);
    drawAssets();
    if (first) requestAnimationFrame(() => parkAll(0));
    if (P.tracks.voice.updatedAt !== voice || first) {
      voice = P.tracks.voice.updatedAt;
      fetch(`/api/project/${encodeURIComponent(name)}/wave`).then((r) => (r.ok ? r.json() : null)).then((w) => { if (live === mine && w) { wave = w; drawWave(); } }).catch(() => {});
    }
  });
  live.addEventListener("history", (m) => {
    if (playing) leaveReplay();
    events = JSON.parse(m.data);
    state = stateAfter(events, events.length);
    drawLog();
    drawWorkers();
    drawState();
  });
  live.addEventListener("events", (m) => {
    const fresh = JSON.parse(m.data);
    const box = $("#log"), low = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
    if (events.length === 0) box.replaceChildren();
    fresh.forEach((e) => { events.push(e); box.append(logLine(e, events.length - 1)); });
    while (box.children.length > KEEP) box.firstChild.remove();
    // New work waits its turn while a replay is on.
    if (playing) { playing.plan = schedule(events); playing.at = playing.plan.steps[playing.index]?.at ?? playing.at; $("#scrub-input").max = events.length; return; }
    fresh.forEach((e, i) => { advance(state, e); setTimeout(() => { if (live === mine && !playing && !hand.mine()) act(e, 900); }, Math.min(i * 140, 1500)); });
    if (low) box.scrollTop = box.scrollHeight;
    drawWorkers();
    drawState();
  });
  live.onerror = () => { if (live === mine && live.readyState !== EventSource.OPEN) $("#state").textContent = "The studio has stopped. Start it again to reconnect."; };
  live.onopen = () => drawState();
}

setInterval(() => { if (P && !playing) { drawWorkers(); drawState(); } }, 1000);
let sized;
addEventListener("resize", () => { clearTimeout(sized); sized = setTimeout(() => { if (P) { drawTimeline(); hand.draw(); } parkAll(0); }, 120); });
$("#workers ol").addEventListener("scroll", () => parkAll(0));
addEventListener("scroll", () => parkAll(0), { passive: true });

const pick = $("#project");
const wantedName = () => { try { return decodeURIComponent(location.hash.slice(1)); } catch { return ""; } };
async function start() {
  const [projects, list] = await Promise.all([fetch("/api/projects").then((r) => r.json()), fetch("/api/assets").then((r) => r.json()).catch(() => [])]);
  assetList = list;
  pick.replaceChildren(...projects.map((p) => el("option", { value: p.name, textContent: p.name })));
  if (!projects.length) { $("#state").textContent = "No projects yet. Run /tapehands:edit on a video first."; drawAssets(); return parkAll(0); }
  if (projects.some((p) => p.name === wantedName())) pick.value = wantedName();
  connect(pick.value);
}
pick.onchange = () => { history.replaceState(null, "", `#${encodeURIComponent(pick.value)}`); connect(pick.value); pick.blur(); };
addEventListener("hashchange", () => { if ([...pick.options].some((o) => o.value === wantedName()) && pick.value !== wantedName()) { pick.value = wantedName(); connect(pick.value); } });
requestAnimationFrame(drawFrame);
start().catch(() => { $("#state").textContent = "The studio could not load. Reload the page."; });
