/** Pure parts of the studio: what each event means and when the replay shows it. */
export const WORKERS = ["words", "voice", "colour", "cutter", "broll", "graphics", "captions", "music", "checker"];
export const NAMES = { words: "Words", voice: "Voice", colour: "Colour", cutter: "Cutter", broll: "B-roll", graphics: "Graphics", captions: "Captions", music: "Music", checker: "Checker", render: "Render" };

const lane = (target) => String(target ?? "").replace(/^tracks\./, "");
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Keep Arabic inside an English sentence from reordering the words and numbers around it. */
export const isolate = (s) => String(s).replace(/[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]+(?:[ ,\u060c]+[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]+)*/g, "\u2067$&\u2069");

/** Who did it, for colour and cursor. The checks after a render count as rendering. */
export const actor = (e) => (e.worker === "verify" ? "render" : NAMES[e.worker] ? e.worker : null);

export function describe(e) {
  const d = e.detail ?? {};
  const who = NAMES[actor(e)] ?? "Project";
  switch (e.action) {
    case "create": return "Project created";
    case "template": return `Look changed to ${e.target}`;
    case "start": return e.worker === "render" ? "Render started" : e.worker === "checker" ? "Checker is looking at the video" : `${who} started`;
    case "transcribe": return `Heard ${count(d.words ?? 0, "word")} (${d.lang ?? "?"}) at ${Math.round(d.start ?? 0)} s`;
    case "speak": return `Read line ${d.line} of ${d.of}`;
    case "retry": return `Listened again: ${d.why ?? "unsure"}`;
    case "warning": return `Listen to this yourself: ${d.why ?? "unsure"}`;
    case "unsure-language": return `Not sure of the language, used ${d.using}`;
    case "cut": return `Cut ${((d.end ?? 0) - (d.start ?? 0)).toFixed(1)} s of ${d.reason === "silence" ? "silence" : String(d.reason ?? "speech").replaceAll("-", " ")}`;
    case "hand-edit": return `You ${d.label}`;
    case "undo": return `You undid: ${d.label}`;
    case "redo": return `You redid: ${d.label}`;
    case "write-track": return `${who} placed ${count(d.items ?? 0, "item")}`;
    case "approve": return `You approved ${e.detail?.scenes ?? 1} scene${e.detail?.scenes === 1 ? "" : "s"}`;
    case "ask-change": return `You asked for a change: ${e.detail?.note ?? ""}`;
    case "reopen": return "You took back an answer in the storyboard";
    case "hook": return `Added the opening ${String(e.target).split("/").at(-1).replace(/\.mp4$/, "")}`;
    case "mark-stale": return `${NAMES[lane(e.target)] ?? lane(e.target)} is now out of date`;
    case "finding": return `Found: ${d.problem ?? "a problem"}`;
    case "send-fix": return `Sent a fix to ${NAMES[e.target] ?? e.target}`;
    case "finish": return d.scenes ? `Storyboard ready, ${d.scenes} scenes` : `Render finished, ${Math.round(d.seconds ?? 0)} s of video`;
    case "pass": return "All file checks passed";
    case "fail": return "A file check failed";
    case "error": return `${who} stopped: ${d.message ?? "error"}`;
    default: return `${who}: ${String(e.action).replaceAll("-", " ")}`;
  }
}

/** How long each action stays on show, in ms, before the whole is squeezed to fit. */
const SHOW = { start: 380, transcribe: 900, "write-track": 850, cut: 240, "mark-stale": 160, finding: 900, "send-fix": 700, finish: 700, retry: 500, error: 700, "hand-edit": 600, pass: 500 };

/**
 * Real work takes minutes and is mostly waiting. The replay keeps the order,
 * drops the waiting, and fits `limit`. Actions under `overlap` run side by side.
 */
export function schedule(events, limit = 45_000, overlap = 0.6) {
  const full = events.map((e) => SHOW[e.action] ?? 350);
  const total = full.reduce((a, b) => a + b * overlap, 0);
  const squeeze = Math.min(1, limit / Math.max(1, total));
  let at = 0;
  const steps = events.map((e, i) => {
    const step = { at, show: Math.max(90, full[i] * Math.max(squeeze, 0.35)) };
    at += full[i] * overlap * squeeze;
    return step;
  });
  return { steps, length: events.length ? Math.max(at, steps.at(-1).at + steps.at(-1).show) : 0 };
}

/** Everything the page shows after the first `n` events. */
export function stateAfter(events, n) {
  const workers = Object.fromEntries(Object.keys(NAMES).map((w) => [w, { status: "waiting", note: "", since: null, progress: null, shown: "none", ranges: [] }]));
  const s = { workers, rendered: false };
  for (let i = 0; i < n; i++) advance(s, events[i]);
  return s;
}

export function advance(s, e) {
  const w = s.workers[actor(e)];
  if (!w) return s;
  const d = e.detail ?? {};
  if (e.action !== "mark-stale") { const text = describe(e).replace(`${NAMES[actor(e)]} `, ""); w.note = text[0].toUpperCase() + text.slice(1); }
  switch (e.action) {
    case "start":
      Object.assign(w, { status: "running", since: e.time, progress: null, ranges: [] });
      // Listening and cutting show piece by piece; other tracks keep their old items until replaced.
      if (e.worker === "words" || e.worker === "cutter") w.shown = "some";
      if (e.worker === "render") s.rendered = false;
      break;
    case "transcribe": case "cut":
      if (w.shown !== "all") w.ranges.push([d.start ?? 0, d.end ?? 0]);
      if (e.action === "transcribe") w.progress = d.end ?? null;
      break;
    case "write-track": Object.assign(w, { status: "ready", shown: "all", progress: null }); break;
    case "mark-stale": { const t = s.workers[lane(e.target)]; if (t) t.status = "stale"; break; }
    case "finish": w.status = "ready"; s.rendered = true; break;
    case "error": w.status = "failed"; break;
  }
  return s;
}
