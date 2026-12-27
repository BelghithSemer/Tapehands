/** The real movement of one picture or title, the same numbers the reel is drawn with. */
const back = (s) => (p) => 1 + (s + 1) * (p - 1) ** 3 + s * (p - 1) ** 2;
const out = (n) => (p) => 1 - (1 - p) ** n;
const WAYS = {
  pop: { ease: back(1.9), time: 0.38, from: { scale: 0.3, turn: -14 } },
  rise: { ease: back(1.15), time: 0.5, from: { y: 620, turn: 7 } },
  drop: { ease: back(1.25), time: 0.5, from: { y: -520, turn: -9 } },
  left: { ease: back(1.1), time: 0.5, from: { x: -900, turn: -10 } },
  right: { ease: back(1.1), time: 0.5, from: { x: 900, turn: 10 } },
  fade: { ease: out(2), time: 0.5, from: { opacity: 0 } },
};
/** Brand reels move less and never tilt; a page that pushes the last one away brings its pictures along. */
const SLIDE = out(4);
const CLEAN = {
  pop: { ease: back(1.7), time: 0.38, from: { scale: 0.82, opacity: 0 } },
  rise: { ease: SLIDE, time: 0.5, from: { y: 170, opacity: 0 } },
  drop: { ease: SLIDE, time: 0.5, from: { y: -170, opacity: 0 } },
  left: { ease: SLIDE, time: 0.5, from: { x: -170, opacity: 0 } },
  right: { ease: SLIDE, time: 0.5, from: { x: 170, opacity: 0 } },
  fade: WAYS.fade,
};
const PAGE = { ease: (p) => (p < 0.5 ? 8 * p ** 4 : 1 - (2 - 2 * p) ** 4 / 2), time: 0.5, from: { y: 1920 } };
const way = (i) => (i.paged ? PAGE : (i.clean ? CLEAN : WAYS)[i.props.enter]);
export const LEAD = 0.12;
export const leadOf = (i) => (i.paged ? PAGE.time / 2 : LEAD);
/** Note on every item how it arrives, from the look and the backgrounds. */
export function prepare(P) {
  const turns = P.tracks.graphics.items.filter((i) => i.type === "ground").map((i) => i.start).sort((a, b) => a - b).slice(1);
  for (const i of [...P.tracks.graphics.items, ...P.tracks.broll.items]) {
    i.clean = P.look.edges === "clean";
    i.paged = !i.props.delay && turns.some((s) => Math.abs(s - i.start) < 1e-3);
  }
}
export const moves = (i) => Boolean(i?.props?.enter && WAYS[i.props.enter]);

/** Where the item is `since` seconds after it arrives. */
export function pose(item, since) {
  const { ease, time, from } = way(item);
  const p = Math.min(1, Math.max(0, since / time)), e = ease(p);
  const go = (a, b) => a + (b - a) * e;
  const turn = item.props.rotate ?? 0;
  return {
    p, e,
    x: item.props.x + go(from.x ?? 0, 0), y: item.props.y + go(from.y ?? 0, 0),
    scale: go(from.scale ?? 1, 1), turn: go(turn + (from.turn ?? 0), turn), opacity: Math.min(1, Math.max(0, go(from.opacity ?? 1, 1))),
  };
}

export function motion({ $, el }) {
  const NS = "http://www.w3.org/2000/svg";
  const make = (tag, at) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(at)) e.setAttribute(k, v); return e; };
  const W = 220, H = 128, LOW = 14, TOP = 26;
  const point = (p, e) => [p * W, H - LOW - e * (H - LOW - TOP)];
  const svg = make("svg", { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "none", "aria-hidden": "true" });
  for (const k of [0.25, 0.5, 0.75]) svg.append(make("path", { d: `M${k * W} 0V${H}M0 ${k * H}H${W}`, class: "grid" }));
  const path = make("path", { class: "curve" }), dot = el("i");
  svg.append(path);
  $("#curve").append(svg, dot);
  const rows = Object.fromEntries([["x", "Position x"], ["y", "Position y"], ["scale", "Scale"], ["turn", "Rotation"], ["opacity", "Opacity"]].map(([k, name]) => {
    const value = el("output"), knob = el("i");
    $("#values").append(el("div", {}, el("span", { textContent: name }), el("b", {}, knob), value));
    return [k, { value, knob }];
  }));
  let shown = null;
  const text = { x: (v) => Math.round(v), y: (v) => Math.round(v), scale: (v) => `${Math.round(v * 100)}%`, turn: (v) => `${v.toFixed(1)}°`, opacity: (v) => `${Math.round(v * 100)}%` };
  const share = { x: (v) => v / 1080, y: (v) => v / 1920, scale: (v) => v / 1.5, turn: (v) => (v + 20) / 40, opacity: (v) => v };
  return {
    draw(item, since, name) {
      $("#motion").classList.toggle("idle", !item);
      if (!item) { if (shown !== null) { shown = null; $("#moving").textContent = "Nothing is moving here"; } return; }
      if (shown !== item) {
        shown = item;
        $("#moving").textContent = name;
        const { ease } = way(item);
        path.setAttribute("d", Array.from({ length: 41 }, (_, i) => `${i ? "L" : "M"}${point(i / 40, ease(i / 40)).map((v) => v.toFixed(1)).join(" ")}`).join(""));
      }
      const now = pose(item, since), [x, y] = point(now.p, now.e);
      dot.style.left = `${(x / W) * 100}%`; dot.style.top = `${(y / H) * 100}%`;
      for (const k of Object.keys(rows)) {
        const t = String(text[k](now[k]));
        if (rows[k].value.textContent !== t) rows[k].value.textContent = t;
        rows[k].knob.style.left = `${Math.min(100, Math.max(0, share[k](now[k]) * 100))}%`;
      }
    },
  };
}
