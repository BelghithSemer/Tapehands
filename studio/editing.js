/** Correcting the edit by hand: cuts on the timeline, words in the transcript. */

const ROOM_AFTER = 0.12, ROOM_BEFORE = 0.08; // the same breathing room the cutter leaves

export const isCut = (w, cuts) => cuts.some((c) => c.start <= w.start + 0.001 && c.end >= w.end - 0.001);

/** An edge inside a word goes to the nearer side of it. The server does the same. */
export function snap(words, at) {
  const w = words.find((x) => x.start < at && at < x.end);
  return w ? (at - w.start < w.end - at ? w.start : w.end) : at;
}

/** The range to remove, or to bring back, for words a to b. */
export function wordRange(words, a, b, duration, keep) {
  const before = words[a - 1], after = words[b + 1];
  if (keep) return { start: Math.max(before?.end ?? 0, words[a].start - ROOM_BEFORE), end: Math.min(after?.start ?? duration, words[b].end + ROOM_AFTER) };
  return { start: before ? Math.min(before.end + ROOM_AFTER, words[a].start) : 0, end: after ? Math.max(after.start - ROOM_BEFORE, words[b].end) : duration };
}

/** Moving one edge of a cut either removes a little more or brings a little back. */
export function moveEdge(cut, edge, to) {
  if (edge === "start") return to < cut.start ? { keep: false, start: to, end: cut.end } : { keep: true, start: cut.start, end: to };
  return to > cut.end ? { keep: false, start: cut.start, end: to } : { keep: true, start: to, end: cut.end };
}

/** Paragraphs for reading: a new one after each long pause. Silent cuts sit between words. */
export function paragraphs(words, cuts) {
  const out = [];
  const loose = cuts.filter((c) => !words.some((w) => w.start >= c.start - 0.001 && w.end <= c.end + 0.001));
  words.forEach((w, i) => {
    const gap = i ? w.start - words[i - 1].end : 0;
    const cut = loose.find((c) => c.start >= (words[i - 1]?.end ?? 0) - 0.001 && c.end <= w.start + 0.001);
    if (!i || gap > 0.7) out.push([]);
    if (cut) out.at(-1).push({ cut });
    out.at(-1).push({ word: w, i });
  });
  const tail = loose.find((c) => c.start >= (words.at(-1)?.end ?? 0) - 0.001);
  if (tail && out.length) out.at(-1).push({ cut: tail });
  return out;
}

export function editing({ $, el, clock, isolate, project, apply, say, leaveReplay, seek, playFrom, cutLane, rows }) {
  let pick = null; // { a, b, from } word indexes, or { cut }
  let typing = null, drag = null, lastEdit = 0, jobs = Promise.resolve(), nudge = null;
  const box = $("#words"), bar = $("#word-bar"), detail = $("#detail"), tools = $("#cut-tools");
  const words = () => project().tracks.words.items;
  const cuts = () => project().tracks.cutter.items;
  const button = (text, title, onclick) => el("button", { textContent: text, title, onclick });

  /** Requests run one after another, each against the project as it is by then. */
  function send(make) {
    leaveReplay();
    const name = project().name;
    jobs = jobs.then(async () => {
      if (project()?.name !== name) return;
      lastEdit = Date.now();
      const res = await fetch(`/api/project/${encodeURIComponent(name)}/edit`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ version: project().version, ...make() }) });
      lastEdit = Date.now();
      if (!res.ok) { say(await res.text()); if (project()?.name === name) apply(project()); return; }
      const { problems, project: next } = await res.json();
      if (project()?.name !== name) return;
      apply(next);
      if (problems.length) say(`Could not follow the edit: ${problems[0]}`);
    }).catch(() => say("The studio has stopped, so this was not saved."));
    return jobs;
  }
  const change = (...edits) => send(() => ({ do: "cuts", edits: edits.map((e) => ({ ...e, start: Math.max(0, e.start), end: Math.min(project().duration, e.end) })) }));

  /* ----- transcript ----- */

  function drawWords() {
    const top = box.scrollTop;
    const fixed = new Set(project().fixed);
    const spans = [];
    box.replaceChildren(...paragraphs(words(), cuts()).map((p) => {
      const line = el("p", { dir: "auto" });
      for (const x of p) {
        if (x.cut) {
          line.append(el("button", { className: "gap", dir: "ltr", textContent: `${(x.cut.end - x.cut.start).toFixed(1)} s`, title: "Silence that was cut. Click to change it.", tabIndex: -1, onclick: () => choose({ cut: x.cut }) }), " ");
          continue;
        }
        const { word: w, i } = x;
        const s = el("span", { textContent: w.props.text, id: w.id, className: `${isCut(w, cuts()) ? "cut" : ""}${w.props.confidence < 0.5 && !fixed.has(w.id) ? " unsure" : ""}` });
        s.setAttribute("role", "option");
        s.dataset.i = i;
        if (s.classList.contains("unsure")) s.title = "Whisper was not sure of this word";
        spans.push(s);
        line.append(s, " ");
      }
      return line;
    }));
    if (!words().length) box.append(el("p", { className: "quiet", textContent: "The words are not ready yet." }));
    box.scrollTop = top;
  }

  function choose(next) {
    pick = next;
    show();
  }

  function show() {
    const some = pick && "a" in pick;
    const [a, b] = some ? [Math.min(pick.a, pick.b), Math.max(pick.a, pick.b)] : [-1, -2];
    for (const s of box.querySelectorAll("[data-i]")) s.setAttribute("aria-selected", Number(s.dataset.i) >= a && Number(s.dataset.i) <= b);
    if (some) { box.setAttribute("aria-activedescendant", words()[pick.b].id); } else box.removeAttribute("aria-activedescendant");
    bar.replaceChildren();
    if (some) {
      const list = words().slice(a, b + 1), gone = list.filter((w) => isCut(w, cuts())).length;
      bar.append(el("span", { className: "quiet", textContent: list.length === 1 ? clock(list[0].start) : `${list.length} words` }));
      if (gone < list.length) bar.append(button("Cut", "Remove from the reel (Delete)", cutPicked));
      if (gone) bar.append(button("Restore", "Bring back into the reel", restorePicked));
      if (list.length === 1) bar.append(button("Fix spelling", "Change this word (Enter)", () => type(a)));
    } else bar.append(el("span", { className: "quiet", textContent: "Click a word, or drag over several." }));
    drawCut();
  }

  const picked = () => [Math.min(pick.a, pick.b), Math.max(pick.a, pick.b)];
  function cutPicked() { const [a, b] = picked(); return change({ keep: false, ...wordRange(words(), a, b, project().duration, false) }); }
  function restorePicked() { const [a, b] = picked(); return change({ keep: true, ...wordRange(words(), a, b, project().duration, true) }); }

  function type(i) {
    const w = words()[i], span = document.getElementById(w.id);
    leaveReplay();
    const input = el("input", { value: w.props.text, maxLength: 80, dir: "auto", spellcheck: false });
    input.setAttribute("aria-label", `Spelling of ${w.props.text}`);
    input.size = Math.max(4, w.props.text.length + 1);
    typing = { id: w.id };
    let over = false;
    const done = (save, back) => {
      if (over) return;
      over = true; typing = null;
      const text = input.value.trim();
      input.replaceWith(span);
      if (back) box.focus({ preventScroll: true });
      if (save && text && text !== w.props.text) { span.textContent = text; send(() => ({ do: "word", id: w.id, text })); }
    };
    input.oninput = () => { input.size = Math.max(4, input.value.length + 1); };
    input.onblur = () => done(true, false);
    input.onkeydown = (e) => { e.stopPropagation(); if (e.isComposing) return; if (e.key === "Enter") done(true, true); else if (e.key === "Escape") done(false, true); };
    span.replaceWith(input);
    input.focus(); input.select();
  }

  const wordAt = (e) => { const s = document.elementFromPoint(e.clientX, e.clientY)?.closest?.("#words [data-i]"); return s ? Number(s.dataset.i) : null; };
  let sweeping = false;
  box.addEventListener("pointerdown", (e) => {
    const i = wordAt(e);
    if (e.button || i === null || e.target.closest("input")) return;
    if (e.pointerType === "mouse") sweeping = true;
    choose(e.shiftKey && pick && "a" in pick ? { a: pick.a, b: i } : { a: i, b: i });
    seek(words()[i].start);
  });
  addEventListener("pointermove", (e) => { if (!sweeping) return; const i = wordAt(e); if (i !== null && pick && i !== pick.b) choose({ a: pick.a, b: i }); });
  addEventListener("pointerup", () => { sweeping = false; });
  box.addEventListener("dblclick", (e) => { const i = wordAt(e); if (i !== null && !typing) type(i); });
  box.addEventListener("keydown", (e) => {
    if (e.target !== box || !words().length || e.ctrlKey || e.metaKey || e.altKey) return;
    const has = pick && "a" in pick;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const from = has ? pick.b : -1;
      const rtl = has && getComputedStyle(document.getElementById(words()[from].id).parentElement).direction === "rtl";
      const to = Math.min(words().length - 1, Math.max(0, from + ((e.key === "ArrowRight") !== rtl ? 1 : -1)));
      choose(e.shiftKey && has ? { a: pick.a, b: to } : { a: to, b: to });
      document.getElementById(words()[to].id).scrollIntoView({ block: "nearest" });
      seek(words()[to].start);
    } else if (e.key === "Enter" && has && pick.a === pick.b) { e.preventDefault(); type(pick.b); }
    else if ((e.key === "Delete" || e.key === "Backspace") && has) { e.preventDefault(); cutPicked(); }
  });

  /* ----- cuts on the timeline ----- */

  const layer = el("div", { className: "edges" });
  rows.append(layer);
  const share = (t) => `${(t / project().duration) * 100}%`;
  const near = (t) => { const w = words(), i = w.findIndex((x) => x.start >= t - 0.001); const [a, b] = [i < 0 ? w.at(-1) : w[i - 1], w[i]]; return [a && `after “${isolate(a.props.text)}”`, b && `before “${isolate(b.props.text)}”`].filter(Boolean).join(", "); };
  const REASON = { silence: "silence", "false-start": "false start", "repeated-take": "repeated take", filler: "filler", other: "" };

  function describeCut(start, end, extra) {
    detail.textContent = `Cut ${clock(start)} to ${clock(end)}, ${(end - start).toFixed(2)} s${extra ? `, ${extra}` : ""}`;
    detail.title = detail.textContent;
    detail.dataset.cut = "yes";
  }

  function drawCut() {
    const held = layer.contains(document.activeElement) ? document.activeElement.dataset.edge : null;
    layer.replaceChildren();
    tools.replaceChildren();
    cutLane().querySelectorAll(".strip.picked").forEach((s) => s.classList.remove("picked"));
    if (!pick?.cut) { if (detail.dataset.cut) { detail.textContent = detail.title = "Click a strip to see what it is."; delete detail.dataset.cut; } return; }
    const c = pick.cut, i = cuts().indexOf(c);
    cutLane().querySelectorAll(".strip")[i]?.classList.add("picked");
    describeCut(c.start, c.end, c.props.by === "user" ? "set by you" : REASON[c.props.reason]);
    const ghost = el("div", { className: "ghost" });
    ghost.style.cssText = `left:${share(c.start)};width:${share(c.end - c.start)}`;
    layer.append(ghost);
    for (const edge of ["start", "end"]) {
      const h = el("button", { className: `edge ${edge}`, title: "Drag, or use the arrow keys" });
      h.setAttribute("role", "slider");
      h.setAttribute("aria-label", edge === "start" ? "Where the cut begins" : "Where the cut ends");
      h.setAttribute("aria-valuemin", 0); h.setAttribute("aria-valuemax", project().duration);
      h.dataset.edge = edge;
      layer.append(h);
      place(h, c[edge]);
      h.onpointerdown = (e) => { if (e.button) return; e.stopPropagation(); e.preventDefault(); h.focus({ preventScroll: true }); h.setPointerCapture(e.pointerId); leaveReplay(); drag = { edge, cut: c, to: c[edge], grip: timeAt(e) - c[edge] }; };
      h.onpointermove = (e) => { if (drag?.cut === c && drag.edge === edge) slide(timeAt(e) - drag.grip); };
      h.onpointerup = () => { if (drag?.cut === c) drop(); };
      h.onpointercancel = () => cancel();
      h.onkeydown = (e) => {
        const by = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
        if (e.key === "Escape" && drag) { e.stopPropagation(); return cancel(); }
        if (!by || e.ctrlKey || e.metaKey) return;
        e.preventDefault(); e.stopPropagation();
        if (!drag) { leaveReplay(); drag = { edge, cut: c, to: c[edge], keys: true }; }
        // Step over a word: an edge cannot rest inside one.
        const want = drag.to + (by * (e.shiftKey ? 10 : 1)) / project().fps;
        const w = words().find((x) => x.start < want - 1e-6 && want + 1e-6 < x.end);
        slide(w ? (by > 0 ? w.end : w.start) : want);
        clearTimeout(nudge); nudge = setTimeout(drop, 700);
      };
      h.onblur = () => { if (drag?.keys) drop(); };
    }
    if (held) layer.querySelector(`[data-edge=${held}]`).focus({ preventScroll: true });
    tools.append(
      button("Play the join", "Play from just before this cut", () => playFrom(Math.max(0, c.start - 1.5))),
      button("Restore", "Bring this part back (Delete)", () => { choose(null); change({ keep: true, start: c.start, end: c.end }); }),
    );
  }
  const place = (h, t) => { h.style.left = share(t); h.setAttribute("aria-valuenow", t.toFixed(2)); h.setAttribute("aria-valuetext", `${clock(t)}, ${near(t)}`); };
  const timeAt = (e) => { const r = rows.getBoundingClientRect(); return ((e.clientX - r.left) / r.width) * project().duration; };

  function slide(t) {
    const { edge, cut } = drag;
    const to = snap(words(), Math.min(project().duration, Math.max(0, t)));
    // Edges cannot cross; restoring the whole cut has its own button.
    drag.to = edge === "start" ? Math.min(to, cut.end - 0.06) : Math.max(to, cut.start + 0.06);
    const [a, b] = edge === "start" ? [drag.to, cut.end] : [cut.start, drag.to];
    place(layer.querySelector(`[data-edge=${edge}]`), drag.to);
    layer.querySelector(".ghost").style.cssText = `left:${share(a)};width:${share(b - a)}`;
    describeCut(a, b, near(drag.to));
    seek(drag.to, true);
  }

  function drop() {
    clearTimeout(nudge);
    if (!drag) return;
    const { edge, cut, to, keys } = drag;
    drag = null;
    if (Math.abs(to - cut[edge]) < 0.005) return drawCut();
    pick = { cut: { ...cut, [edge]: to } }; // found again by position once saved
    change(moveEdge(cut, edge, to)).then(() => { if (keys) layer.querySelector(`[data-edge=${edge}]`)?.focus({ preventScroll: true }); });
  }
  function cancel() { clearTimeout(nudge); if (!drag) return; drag = null; drawCut(); }

  /** Dragging across an empty part of the Cutter row makes a new cut. */
  function begin(e) {
    const from = timeAt(e);
    const ghost = el("div", { className: "ghost" });
    let to = from;
    const move = (m) => {
      to = timeAt(m);
      const [a, b] = [from, to].sort((x, y) => x - y).map((t) => snap(words(), Math.min(project().duration, Math.max(0, t))));
      if (Math.abs(m.clientX - e.clientX) < 5) return ghost.remove();
      layer.append(ghost);
      ghost.style.cssText = `left:${share(a)};width:${share(b - a)}`;
      describeCut(a, b);
    };
    const stop = (save) => {
      removeEventListener("pointermove", move); removeEventListener("pointerup", up); removeEventListener("pointercancel", off);
      const made = ghost.isConnected;
      ghost.remove();
      if (!save || !made) return;
      const [a, b] = [from, to].sort((x, y) => x - y);
      pick = { cut: { start: a, end: b } };
      change({ keep: false, start: a, end: b });
    };
    const up = () => stop(true), off = () => stop(false);
    leaveReplay();
    addEventListener("pointermove", move); addEventListener("pointerup", up); addEventListener("pointercancel", off);
  }

  document.addEventListener("keydown", (e) => {
    if (e.target.closest("input:not([type=range]),select") || !project()) return;
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (k === "z" || k === "y")) {
      e.preventDefault();
      const back = k === "z" && !e.shiftKey;
      undo(back ? "undo" : "redo");
    } else if ((k === "delete" || k === "backspace") && pick?.cut && !e.target.closest("#words")) { e.preventDefault(); const c = pick.cut; choose(null); change({ keep: true, start: c.start, end: c.end }); }
  });
  function undo(what) { cancel(); send(() => ({ do: what })); }
  $("#undo").onclick = () => undo("undo");
  $("#redo").onclick = () => undo("redo");

  return {
    /** The project changed: draw again and find the selection in it. */
    draw() {
      clearTimeout(nudge);
      drag = null;
      if (pick?.cut) {
        const mid = (pick.cut.start + pick.cut.end) / 2;
        const same = cuts().find((c) => c.start <= mid && c.end >= mid);
        pick = same ? { cut: same } : null;
      } else if (pick && Math.max(pick.a, pick.b) >= words().length) pick = null;
      if (!typing) drawWords();
      for (const [id, label] of [["undo", project().undo], ["redo", project().redo]]) { const b = $(`#${id}`); b.disabled = !label; b.title = label ? `${id === "undo" ? "Undo" : "Redo"}: ${label}` : `Nothing to ${id}`; }
      show();
    },
    clear() { pick = null; typing = null; drag = null; detail.textContent = "Click a strip to see what it is."; },
    chooseCut(c) { choose({ cut: c }); },
    chooseNone() { if (pick?.cut) choose(null); },
    begin,
    /** Our own changes are already on screen; nobody needs to act them out. */
    mine: () => Date.now() - lastEdit < 2500,
    busy: () => Boolean(drag || typing),
    follow(t) {
      const w = words().find((x) => t >= x.start && t < x.end)?.id;
      const old = box.querySelector(".now");
      if (old?.id === w) return;
      old?.classList.remove("now");
      if (w) document.getElementById(w)?.classList.add("now");
    },
  };
}
