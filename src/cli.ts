import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { listAssets } from "./assets.ts";
import { joinFrame, readHooks, renderHooks, saveHooks } from "./hooks.ts";
import { answer, describeBoard, readStoryboard, storyboard } from "./storyboard.ts";
import { logEvent } from "./events.ts";
import { render } from "./render.ts";
import { startStudio } from "./studio.ts";
import { newTimeline, readTimeline, refreshStatus, timelinePath, WORKERS, writeTimeline, writeTrack, type Finding, type Timeline, type Worker } from "./timeline.ts";
import { probe, run, tools } from "./tools.ts";
import { verify } from "./verify.ts";
import { addSeen, check, logFindings, ROUNDS, Seen, settingsFrom } from "./workers/checker.ts";
import { Takes } from "./workers/cutter.ts";
import { Plan } from "./workers/scenes.ts";
import { refresh, replan, respell, work, type Fixes } from "./work.ts";
import { narrate, Script } from "./narrate.ts";
import { Look } from "./look.ts";

const HELP = `Tapehands

  edit <video> [--name n] [--language auto|ar|fr|en] [--stop-for-takes]
                                   (add --template plain for captions only)
                                   run everything and export the MP4
  narrate <name> <script.json>     make a reel from a written script, read by a voice on this computer
                                   (again with a changed script or voice: only new lines are read)
  transcript <project>             list the words with ids and times
  takes <project> <file.json>      save the takes to remove and re-cut
  assets                           list images, clips and sounds in ./assets
  template <project> paper|plain   choose the look
  plan <project> <file.json>       place images, clips, graphics and sound on words, and set the colours
  run <project> <worker> [--set key=value ...]
                                   run one worker again
  fix-word <project> <id> <text>   correct a word Whisper got wrong
  refresh <project>                re-run whatever is out of date
  render <project> [--quality draft|looks|high] [--whole]
                                   draws only what changed since the last render
  storyboard <project>             make a still of every scene, and list the answers given
  approve <project>                approve every scene that has no change request
  hook <project> <video> [--name n] [--language auto|ar|fr|en]
                                   add another opening; it becomes a project of its own
  hooks <project> [--from w0012] [--quality q]
                                   put every opening in front of the reel, from that word on
  check <project> [--restart]      look for problems and extract frames
  findings <project> <file.json>   add what you saw in the frames
  fix <project>                    send the fixes to the workers, render, check again (2 rounds at most)
  verify <project>                 measure the finished file
  studio [project] [--port n] [--open]
                                   watch, replay and correct the work in a local web page
  status <project>
  doctor                           check the tools

Projects live in ./projects (or set TAPEHANDS_PROJECTS).`;

const PROJECTS = path.resolve(process.env.TAPEHANDS_PROJECTS ?? "projects");

function projectDir(name: string | undefined): string {
  if (!name) throw new Error("which project?");
  for (const dir of [path.join(PROJECTS, name), path.resolve(name)]) if (fs.existsSync(timelinePath(dir))) return dir;
  throw new Error(`no project called "${name}" in ${PROJECTS}`);
}

const slugOf = (name: string) => name.normalize("NFC").replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^[^\p{L}\p{N}]+/u, "") || "reel";

async function create(video: string, name: string | undefined, language: string | undefined): Promise<string> {
  const source = path.resolve(video);
  if (!fs.existsSync(source)) throw new Error(`${source} does not exist`);
  const slug = slugOf(name ?? path.parse(source).name);
  const dir = path.join(PROJECTS, slug);
  const bytes = fs.statSync(source).size;
  if (fs.existsSync(timelinePath(dir))) {
    const old = readTimeline(dir);
    if (old.source.path !== source || old.source.bytes !== bytes) throw new Error(`project "${slug}" already belongs to another video. Pass --name.`);
    if (language && old.tracks.words.params.language !== language) {
      old.tracks.words.params.language = language;
      old.tracks.words.updatedAt = null;
      old.tracks.words.status = "empty";
      writeTimeline(dir, old);
    }
    return dir;
  }
  const p = await probe(source);
  if (!p.hasAudio) throw new Error("this video has no sound");
  fs.mkdirSync(path.join(dir, "work"), { recursive: true });
  writeTimeline(dir, newTimeline(slug, { path: source, width: p.width, height: p.height, fps: p.fps, hdr: p.hdr, faceless: p.faceless, bytes, focus: { x: 0.5, y: 0.5 } }, p.duration, language ? { words: { language } } : {}));
  logEvent(dir, "project", "create", "timeline.json", { source });
  return dir;
}

function transcript(t: Timeline): string {
  const lines: string[] = [];
  let line = "";
  t.tracks.words.items.forEach((w, i, all) => {
    const gap = w.start - (all[i - 1]?.end ?? 0);
    if (i === 0 || gap > 0.4) {
      if (line) lines.push(line);
      line = `${gap > 0.4 && i ? `  (pause ${gap.toFixed(1)} s)\n` : ""}[${w.start.toFixed(2)}] `;
    }
    line += `${w.id}:${w.props.text}${w.props.confidence < 0.5 ? "(?)" : ""} `;
  });
  return [...lines, line].join("\n");
}

async function report(dir: string): Promise<void> {
  const checks = await verify(dir);
  for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}: ${c.detail}`);
  logEvent(dir, "verify", checks.every((c) => c.ok) ? "pass" : "fail", "output.mp4");
  if (!checks.every((c) => c.ok)) process.exitCode = 1;
}

const show = (f: Finding) => console.log(`${f.id}  ${f.props.worker.padEnd(8)} ${f.props.problem}\n      ${f.props.fix ? `fix: ${JSON.stringify(f.props.fix)}` : "no automatic fix"}`);

async function inspect(dir: string, round: number): Promise<void> {
  const t = readTimeline(dir);
  logEvent(dir, "checker", "start", "output.mp4", { round });
  const { findings, frames } = await check(dir, t);
  await writeTrack(dir, "checker", t, findings, { round });
  logFindings(dir, findings);
  console.log(`checked   ${round} of ${ROUNDS} fix rounds used, ${findings.length} measured problem${findings.length === 1 ? "" : "s"}`);
  findings.forEach(show);
  console.log(`\nframes to look at:\n${frames.join("\n")}`);
}

/** Send every fix to the worker that owns it, then render and check again. */
async function fix(dir: string, quality: string | undefined): Promise<void> {
  const t = readTimeline(dir);
  const round = Number(t.tracks.checker.params.round ?? 0);
  if (t.tracks.checker.status !== "ready") throw new Error("the edit changed since the last check. Run \"check\" first.");
  if (round >= ROUNDS) throw new Error(`${ROUNDS} fix rounds are done. Tell the user what is left instead of fixing again.`);
  const open = t.tracks.checker.items.filter((f) => f.props.fix && !f.props.sent);
  if (!open.length) throw new Error("no finding has a fix to send");
  const changes = settingsFrom(t, open);
  await writeTrack(dir, "checker", t, t.tracks.checker.items.map((f) => (open.includes(f) ? { ...f, props: { ...f.props, sent: true } } : f)), { round: round + 1 });
  for (const f of open) logEvent(dir, "checker", "send-fix", f.props.worker, { id: f.id, fix: f.props.fix });
  // Upstream first, so nobody works from an old transcript.
  for (const w of WORKERS) {
    if (!changes.has(w)) continue;
    // Worked out again here, because a corrected word also changes the plans that quote it.
    const set = settingsFrom(readTimeline(dir), open.filter((f) => f.props.worker === w)).get(w);
    if (!set) throw new Error(`a finding for ${w} carries a fix that belongs to another worker`);
    if (w === "words" && Object.keys(set).join() === "fixes") await respell(dir, () => set.fixes as Fixes);
    else await work(dir, w, set);
  }
  await refresh(dir);
  // Keep the files Claude edits by hand in step with the timeline.
  const now = readTimeline(dir);
  const look = now.tracks.graphics.params.look;
  const plan = { ...(look ? { look } : {}), ...Object.fromEntries((["broll", "graphics", "music"] as const).map((w) => [w, now.tracks[w].params.plan ?? []])) };
  if (Object.values(plan).some((p) => Array.isArray(p) && p.length)) fs.writeFileSync(path.join(dir, "plan.json"), JSON.stringify(plan, null, 1) + "\n");
  if (changes.has("cutter")) fs.writeFileSync(path.join(dir, "takes.json"), JSON.stringify(now.tracks.cutter.params.takes ?? [], null, 1) + "\n");
  console.log(`rendered  ${await render(dir, { quality })}`);
  await inspect(dir, round + 1);
}

function settings(list: string[]): Record<string, unknown> {
  return Object.fromEntries(list.map((s) => {
    const i = s.indexOf("=");
    if (i < 1) throw new Error(`--set needs key=value, got "${s}"`);
    const raw = s.slice(i + 1);
    try { return [s.slice(0, i), JSON.parse(raw)]; } catch { return [s.slice(0, i), raw]; }
  }));
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { name: { type: "string" }, language: { type: "string" }, "stop-for-takes": { type: "boolean" }, template: { type: "string" }, set: { type: "string", multiple: true }, quality: { type: "string" }, restart: { type: "boolean" }, whole: { type: "boolean" }, from: { type: "string" }, port: { type: "string" }, open: { type: "boolean" }, help: { type: "boolean", short: "h" } },
  });
  const [command, a, b, ...rest] = positionals;
  if (!command || values.help) return console.log(HELP);
  switch (command) {
    case "edit": {
      if (!a) throw new Error("edit needs a video file");
      const dir = await create(a, values.name, values.language);
      if (values.template) {
        if (values.template !== "paper" && values.template !== "plain") throw new Error("template must be paper or plain");
        writeTimeline(dir, { ...readTimeline(dir), template: values.template });
      }
      console.log(`project   ${dir}`);
      if (values["stop-for-takes"]) {
        await refresh(dir, ["words", "voice", "colour", "cutter"]);
        return console.log(`\n${transcript(readTimeline(dir))}`);
      }
      await refresh(dir);
      console.log(`rendered  ${await render(dir, values)}`);
      return report(dir);
    }
    case "narrate": {
      if (!a || !b) throw new Error("narrate needs a name and a script file");
      const parsed = Script.safeParse(JSON.parse(fs.readFileSync(b, "utf8")));
      if (!parsed.success) throw new Error(`the script is not valid:\n${z.prettifyError(parsed.error)}`);
      const slug = slugOf(a);
      const dir = path.join(PROJECTS, slug);
      await narrate(dir, slug, parsed.data);
      await refresh(dir);
      for (const p of await replan(dir)) console.warn(`the plan no longer fits: ${p}`);
      return console.log(`project   ${dir}\n\n${transcript(readTimeline(dir))}`);
    }
    case "transcript": return console.log(transcript(readTimeline(projectDir(a))));
    case "takes": {
      if (!b) throw new Error("takes needs a JSON file");
      return work(projectDir(a), "cutter", { takes: Takes.parse(JSON.parse(fs.readFileSync(b, "utf8"))) });
    }
    case "assets": {
      const list = await listAssets();
      return console.log(list.join("\n") || "assets/ is empty");
    }
    case "template": {
      if (b !== "paper" && b !== "plain") throw new Error("template must be paper or plain");
      const dir = projectDir(a);
      const t = readTimeline(dir);
      if (t.source.faceless && b === "plain") throw new Error("a video without a picture needs the paper template");
      if (b === "plain" && (t.tracks.broll.items.length || t.tracks.graphics.items.length)) throw new Error("the plain template shows no B-roll or graphics. Clear both lists with \"plan\" first.");
      writeTimeline(dir, { ...t, template: b });
      logEvent(dir, "project", "template", b);
      return console.log(`template is now ${b}`);
    }
    case "plan": {
      if (!b) throw new Error("plan needs a JSON file");
      const dir = projectDir(a);
      const plan = z.strictObject({ broll: Plan.optional(), graphics: Plan.optional(), music: Plan.optional(), look: Look.partial().optional() }).parse(JSON.parse(fs.readFileSync(b, "utf8")));
      if (plan.look) await work(dir, "graphics", { look: plan.look, ...(plan.graphics ? { plan: plan.graphics } : {}) }, true);
      for (const w of ["broll", "graphics", "music"] as const) if (plan[w] && !(w === "graphics" && plan.look)) await work(dir, w, { plan: plan[w] }, true);
      return;
    }
    case "run": {
      if (!WORKERS.includes(b as Worker)) throw new Error(`worker must be one of ${WORKERS.join(", ")}`);
      const dir = projectDir(a);
      await work(dir, b as Worker, settings(values.set ?? []));
      const stale = WORKERS.filter((w) => readTimeline(dir).tracks[w].status === "stale");
      if (stale.length) console.log(`stale: ${stale.join(", ")} (run "refresh")`);
      return;
    }
    case "fix-word": {
      const dir = projectDir(a);
      const text = rest.join(" ").trim();
      const t = readTimeline(dir);
      const w = t.tracks.words.items.find((x) => x.id === b);
      if (!w || !text) throw new Error("fix-word needs a word id from the transcript and the new text");
      const fixes = (t.tracks.words.params.fixes ?? {}) as Fixes;
      // Keep what Whisper heard, so the fix still applies if words is run again.
      const was = fixes[w.id]?.text === w.props.text ? fixes[w.id]!.was : w.props.text;
      await respell(dir, () => ({ ...fixes, [w.id]: { was, text } }));
      return console.log(`${w.id}: "${w.props.text}" is now "${text}". Run "refresh" then "render".`);
    }
    case "refresh": return refresh(projectDir(a));
    case "storyboard": {
      const dir = projectDir(a);
      return console.log(describeBoard(dir, await storyboard(dir)));
    }
    case "approve": {
      const dir = projectDir(a);
      return console.log(describeBoard(dir, answer(dir, { look: "all", state: "approved", note: "" })));
    }
    case "hook": {
      if (!b) throw new Error("hook needs a video file");
      const main = projectDir(a);
      const t = readTimeline(main);
      const given = values.language ?? (t.tracks.words.params.language as string | undefined);
      const dir = await create(b, `${path.basename(main)}-${values.name ?? path.parse(b).name}`, given);
      if (readTimeline(dir).template !== t.template && !readTimeline(dir).source.faceless) writeTimeline(dir, { ...readTimeline(dir), template: t.template });
      const old = readHooks(main);
      if (!old.hooks.includes(path.basename(dir))) saveHooks(main, { ...old, hooks: [...old.hooks, path.basename(dir)] });
      await refresh(dir, ["words", "voice", "colour", "cutter"]);
      return console.log(`project   ${dir}\n\n${transcript(readTimeline(dir))}`);
    }
    case "hooks": {
      const dir = projectDir(a);
      if (values.from) {
        await refresh(dir);
        joinFrame(readTimeline(dir), values.from);
        saveHooks(dir, { ...readHooks(dir), from: values.from });
      }
      for (const { file, checks } of await renderHooks(dir, path.dirname(dir), values.quality)) {
        console.log(`rendered  ${file}`);
        for (const c of checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}: ${c.detail}`);
        if (!checks.every((c) => c.ok)) process.exitCode = 1;
      }
      return;
    }
    case "render": {
      const dir = projectDir(a);
      const asked = readStoryboard(dir)?.scenes.filter((s) => s.state === "change").length;
      if (asked) console.warn(`note      ${asked} scene${asked === 1 ? " has" : "s have"} a change request in the storyboard`);
      console.log(`rendered  ${await render(dir, values)}`);
      return report(dir);
    }
    case "check": {
      const dir = projectDir(a);
      return inspect(dir, values.restart ? 0 : Number(readTimeline(dir).tracks.checker.params.round ?? 0));
    }
    case "findings": {
      if (!b) throw new Error("findings needs a JSON file");
      const dir = projectDir(a);
      const t = readTimeline(dir);
      if (t.tracks.checker.status !== "ready") throw new Error("the edit changed since the last check. Run \"check\" first.");
      const all = addSeen(t, Seen.parse(JSON.parse(fs.readFileSync(b, "utf8"))));
      settingsFrom(t, all);
      await writeTrack(dir, "checker", t, all, t.tracks.checker.params);
      logFindings(dir, all.filter((f) => f.props.source === "claude"));
      return all.forEach(show);
    }
    case "fix": return fix(projectDir(a), values.quality);
    case "verify": return report(projectDir(a));
    case "status": {
      const t = refreshStatus(readTimeline(projectDir(a)));
      for (const w of WORKERS) console.log(`${w.padEnd(9)} ${t.tracks[w].status.padEnd(6)} ${t.tracks[w].items.length} items`);
      return;
    }
    case "studio": {
      if (a) projectDir(a);
      const port = Number(values.port ?? 4848);
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("--port needs a number");
      const { url } = await startStudio({ projects: PROJECTS, port });
      const page = a ? `${url}#${encodeURIComponent(path.basename(projectDir(a)))}` : url;
      console.log(`studio    ${page}\nLeave this running. Ctrl+C stops it.`);
      if (values.open) await run(process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open", [page]).catch(() => {});
      return;
    }
    case "doctor": {
      console.log(`node      ${process.version}`);
      const v = (await run(tools.ffmpeg(), ["-version"])).stdout.toString().split("\n")[0];
      await run(tools.whisper(), ["--help"]);
      console.log(`ffmpeg    ${v}\nwhisper   ${tools.whisper()}\nmodel     ${tools.model()}`);
      const chrome = await run(process.execPath, [tools.hyperframes(), "browser", "path"], { env: { HYPERFRAMES_NO_TELEMETRY: "1" } });
      return console.log(`chrome    ${chrome.stdout.toString().trim()}`);
    }
    default: throw new Error(`unknown command "${command}"\n\n${HELP}`);
  }
}

main().catch((e: Error) => {
  console.error(`error: ${e.message}`);
  process.exitCode = 1;
});
