/** One still per scene. Approve it, or say what should change; Claude reads the answers. */
export function storyboard({ $, el, clock, say, apply, project, seek }) {
  const box = $("#board");
  let shown = "";
  let writing = null; // the scene whose note is being written

  async function send(answer) {
    const P = project();
    try {
      const r = await fetch(`/api/project/${encodeURIComponent(P.name)}/storyboard`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(answer) });
      if (!r.ok) throw new Error(await r.text());
      writing = null;
      if (project()?.name === P.name) apply((await r.json()).project);
    } catch (e) { say(e instanceof TypeError ? "The studio has stopped, so the answer was not saved." : e.message); }
  }

  function row(P, s, i) {
    const word = { open: "", approved: "Approved", change: "Change asked" }[s.state];
    const about = el("div", { className: "about" });
    const still = el("button", { className: "still", title: "Go to this moment", onclick: () => seek(s.source) }, el("img", { src: `/api/project/${encodeURIComponent(P.name)}/still/${s.look}`, alt: `Scene ${i + 1}`, loading: "lazy" }));
    about.append(el("b", {}, `${i + 1}. ${clock(s.start)} `, el("span", { textContent: word })), el("p", { className: "quiet", dir: "auto", textContent: s.said || "No words" }));
    if (writing === s.look) {
      const note = el("textarea", { value: s.note, maxLength: 500, placeholder: "What should change?", ariaLabel: `What should change in scene ${i + 1}` });
      const save = () => (note.value.trim() ? send({ look: s.look, state: "change", note: note.value }) : note.focus());
      note.onkeydown = (e) => { if (e.key === "Escape") { e.stopPropagation(); writing = null; draw(true); } else if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); save(); } };
      about.append(note, el("div", { className: "buttons" }, el("button", { className: "main", textContent: "Save", onclick: save }), el("button", { textContent: "Cancel", onclick: () => { writing = null; draw(true); } })));
    } else {
      if (s.note) about.append(el("p", { dir: "auto", textContent: s.note, title: s.note }));
      const change = el("button", { textContent: s.note ? "Edit note" : "Change", onclick: () => { writing = s.look; draw(true); box.querySelector("textarea")?.focus(); } });
      about.append(el("div", { className: "buttons" }, s.state === "approved" ? el("button", { textContent: "Take back", onclick: () => send({ look: s.look, state: "open" }) }) : el("button", { textContent: "Approve", onclick: () => send({ look: s.look, state: "approved" }) }), change));
    }
    return el("li", { className: s.state }, still, about);
  }

  function draw(force = false) {
    const P = project();
    const b = P?.storyboard;
    const now = JSON.stringify([P?.name, b]);
    // Never redraw under someone who is typing.
    if (!force && (now === shown || (writing && JSON.parse(shown || "[]")[0] === P?.name))) return;
    if (JSON.parse(shown || "[]")[0] !== P?.name) writing = null;
    shown = now;
    if (!b) return box.replaceChildren(el("p", { className: "quiet", textContent: "No storyboard yet. Claude makes one before rendering: a still of every scene, for you to approve or change." }));
    const top = box.querySelector("ol")?.scrollTop ?? 0;
    const n = (state) => b.scenes.filter((s) => s.state === state).length;
    const left = n("open");
    const text = !b.current ? "The edit changed after these stills were made." : n("change") ? `${n("change")} to change. Tell Claude when you are done.` : left ? `${left} of ${b.scenes.length} still to approve` : "All scenes approved. Tell Claude to render.";
    const list = el("ol", {}, ...b.scenes.map((s, i) => row(P, s, i)));
    box.replaceChildren(el("div", { className: "board-head" }, el("p", { textContent: text }), ...(left ? [el("button", { textContent: left === b.scenes.length ? "Approve all" : "Approve the rest", onclick: () => send({ look: "all", state: "approved" }) })] : [])), list);
    list.scrollTop = top;
  }
  return { draw };
}
