import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { ASSETS, assets } from "./assets.ts";
import { edit, history, Refusal, Request, versionOf } from "./edit.ts";
import { placeCaptions } from "./compose.ts";
import { lookOf } from "./look.ts";
import { styleOf } from "./compose.ts";
import { hookVideo, readHooks } from "./hooks.ts";
import { Answer, answer, boardFile, isCurrent, readStoryboard, stillFile } from "./storyboard.ts";
import { readTimeline, timelinePath, timeMapOf } from "./timeline.ts";
import { ffmpeg, pcm, ROOT } from "./tools.ts";
import { renderStamp, stampFile } from "./workers/checker.ts";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".woff2": "font/woff2",
  ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/mp4", ".webm": "video/webm", ".mkv": "video/webm",
  ".wav": "audio/wav", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".ogg": "audio/ogg", ".flac": "audio/flac", ".jpg": "image/jpeg",
};
const PAGE: Record<string, string> = { "/": "index.html", "/studio.js": "studio.js", "/replay.js": "replay.js", "/editing.js": "editing.js", "/storyboard.js": "storyboard.js", "/motion.js": "motion.js", "/studio.css": "studio.css" };
const FONTS: Record<string, string> = {
  "inter-400": "inter/files/inter-latin-400-normal", "inter-600": "inter/files/inter-latin-600-normal", "inter-700": "inter/files/inter-latin-700-normal",
  "inter-ext-400": "inter/files/inter-latin-ext-400-normal", "cairo-600": "cairo/files/cairo-arabic-600-normal",
};

class Refused extends Error {
  readonly code: number;
  constructor(code: number, message: string) { super(message); this.code = code; }
}

/** Resolve a name inside a folder, or refuse. Never trusts the request. */
export function inside(root: string, name: string): string {
  const full = path.resolve(root, name);
  if (name.includes("\0") || !full.startsWith(path.resolve(root) + path.sep)) throw new Refused(404, "not found");
  return full;
}

/** Bytes to send for a Range header; null means the whole file, undefined a bad range. */
export function byteRange(header: string | undefined, size: number): { from: number; to: number } | null | undefined {
  const m = header ? /^bytes=(\d*)-(\d*)$/.exec(header) : null;
  if (!m || (!m[1] && !m[2])) return null;
  const from = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const to = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return from > to || from >= size ? undefined : { from, to };
}

function sendFile(req: http.IncomingMessage, res: http.ServerResponse, file: string, cache = "no-cache"): void {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw new Refused(404, "not found");
  const head: http.OutgoingHttpHeaders = { "content-type": TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream", "accept-ranges": "bytes", "cache-control": cache };
  const range = byteRange(req.headers.range, stat.size);
  if (range === undefined) { res.writeHead(416, { "content-range": `bytes */${stat.size}` }).end(); return; }
  const { from, to } = range ?? { from: 0, to: stat.size - 1 };
  head["content-length"] = stat.size ? to - from + 1 : 0;
  if (range) head["content-range"] = `bytes ${from}-${to}/${stat.size}`;
  res.writeHead(range ? 206 : 200, head);
  if (req.method === "HEAD" || !stat.size) { res.end(); return; }
  const stream = fs.createReadStream(file, { start: from, end: to });
  stream.on("error", () => res.destroy());
  res.on("close", () => stream.destroy());
  stream.pipe(res);
}

/** Whole lines from a byte offset on. A line still being written is left for next time. */
export function readEvents(file: string, offset: number): { events: unknown[]; offset: number } {
  const size = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  if (size < offset) offset = 0;
  if (size === offset) return { events: [], offset };
  const fd = fs.openSync(file, "r");
  try {
    const buffer = Buffer.alloc(size - offset);
    const text = buffer.subarray(0, fs.readSync(fd, buffer, 0, buffer.length, offset));
    const end = text.lastIndexOf(10) + 1;
    const events = text.subarray(0, end).toString("utf8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as unknown]; } catch { return []; } });
    return { events, offset: offset + end };
  } finally {
    fs.closeSync(fd);
  }
}

/** A small JSON body, sent by the studio page itself. */
async function body(req: http.IncomingMessage): Promise<unknown> {
  // A form on another website can post here, but cannot fake these two.
  if (req.headers.origin !== `http://${req.headers.host}`) throw new Refused(403, "only the studio page can edit");
  if (!/^application\/json\b/.test(req.headers["content-type"] ?? "")) throw new Refused(415, "send JSON");
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req as AsyncIterable<Buffer>) {
    if ((size += part.length) > 20_000) throw new Refused(413, "too large");
    parts.push(part);
  }
  try { return JSON.parse(Buffer.concat(parts).toString("utf8")); } catch { throw new Refused(400, "not JSON"); }
}

/** What the page needs to know about one project. */
function snapshot(dir: string) {
  const t = readTimeline(dir);
  const map = timeMapOf(t);
  const video = fs.statSync(path.join(dir, "output.mp4"), { throwIfNoEntry: false });
  let shown: { id: string; start: number; end: number }[] = [];
  try { shown = placeCaptions(t); } catch { /* captions are waiting to be run again */ }
  const { undo, redo } = history(dir);
  const plans = (["broll", "graphics", "music"] as const).flatMap((w) => {
    const here = new Set(t.tracks[w].items.map((i) => i.id));
    return ((t.tracks[w].params.plan ?? []) as { type: string; props: { text?: string; file?: string } }[]).filter((_, i) => !here.has(`${w}${String(i + 1).padStart(3, "0")}`)).map((p) => ({ worker: w, name: p.props?.text ?? p.props?.file ?? p.type }));
  });
  const board = readStoryboard(dir);
  const stamp = fs.existsSync(stampFile(dir)) ? fs.readFileSync(stampFile(dir), "utf8") : null;
  return {
    name: path.basename(dir), duration: t.duration, template: t.template, fps: t.fps,
    source: { file: path.basename(t.source.path), width: t.source.width, height: t.source.height, faceless: t.source.faceless, focus: t.source.focus, found: fs.existsSync(t.source.path) },
    tracks: Object.fromEntries(Object.entries(t.tracks).map(([w, tr]) => [w, { status: tr.status, updatedAt: tr.updatedAt, items: tr.items }])),
    output: { duration: map.duration, segments: map.segments.map((s) => ({ from: s.from / t.fps, to: s.to / t.fps })) },
    shown,
    look: lookOf(t.tracks.graphics.params),
    captionBottom: styleOf(t).bottom,
    version: versionOf(t),
    undo: undo.at(-1)?.label ?? null, redo: redo.at(-1)?.label ?? null,
    /** Words a person has checked and corrected. */
    fixed: Object.keys((t.tracks.words.params.fixes ?? {}) as object),
    /** Planned items that are out of the edit because their words are cut. */
    hidden: plans,
    storyboard: board ? { current: isCurrent(board, t), scenes: board.scenes } : null,
    /** Other openings that have been rendered. */
    openings: readHooks(dir).hooks.flatMap((name) => { const s = fs.statSync(hookVideo(dir, name), { throwIfNoEntry: false }); return s ? [{ name, version: Math.round(s.mtimeMs) }] : []; }),
    video: video ? { version: Math.round(video.mtimeMs), current: stamp === renderStamp(t) } : null,
  };
}

export async function startStudio({ projects, port }: { projects: string; port: number }): Promise<{ url: string; close: () => Promise<void> }> {
  const thumbs = path.join(os.tmpdir(), "tapehands-thumbs");
  let queue: Promise<unknown> = Promise.resolve();
  let assetList: ReturnType<typeof assets> | null = null;
  let editing: Promise<unknown> = Promise.resolve();
  const waves = new Map<string, Promise<number[]>>();
  const project = (name: string) => {
    const dir = inside(projects, name);
    if (path.dirname(dir) !== path.resolve(projects) || !fs.existsSync(timelinePath(dir))) throw new Refused(404, "no such project");
    return dir;
  };

  const handle = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    // Only this computer, and only by its own name: a website cannot point its own domain here.
    const host = (req.headers.host ?? "").replace(/:\d+$/, "");
    if (host !== "127.0.0.1" && host !== "localhost") throw new Refused(403, "open the studio on 127.0.0.1");
    const changes = req.method === "POST" && /^\/api\/project\/[^/]+\/(edit|storyboard)$/.test(req.url ?? "");
    if (req.method !== "GET" && req.method !== "HEAD" && !changes) throw new Refused(405, "this address only reads");
    if (req.headers["sec-fetch-site"] === "cross-site" && (changes || req.headers["sec-fetch-mode"] !== "navigate")) throw new Refused(403, "not from another site");
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("cross-origin-resource-policy", "same-origin");
    res.setHeader("content-security-policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'self'");
    let parts: string[];
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    try { parts = pathname.split("/").slice(1).map(decodeURIComponent); } catch { throw new Refused(400, "bad address"); }
    const json = (value: unknown) => { res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }).end(JSON.stringify(value)); };

    if (PAGE[pathname]) return sendFile(req, res, path.join(ROOT, "studio", PAGE[pathname]!));
    const [area, name = "", what = ""] = parts;
    if (area === "font" && Object.hasOwn(FONTS, name)) return sendFile(req, res, path.join(ROOT, "node_modules/@fontsource", `${FONTS[name]}.woff2`), "max-age=604800");
    if (area === "asset") return sendFile(req, res, inside(ASSETS, parts.slice(1).join("/")));
    if (area === "thumb") {
      const file = inside(ASSETS, parts.slice(1).join("/"));
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      if (!stat) throw new Refused(404, "not found");
      const thumb = path.join(thumbs, `${createHash("sha1").update(`${file}|${stat.mtimeMs}`).digest("hex")}.jpg`);
      if (!fs.existsSync(thumb)) {
        fs.mkdirSync(thumbs, { recursive: true });
        // One at a time: source pictures can be very large.
        const job = queue.then(() => (fs.existsSync(thumb) ? null : ffmpeg(["-i", file, "-frames:v", "1", "-update", "1", "-vf", "scale=240:-2,format=yuvj420p", thumb])));
        queue = job.catch(() => {});
        await job;
      }
      return sendFile(req, res, thumb, "max-age=3600");
    }
    if (area !== "api") throw new Refused(404, "not found");
    if (name === "projects" && !what) {
      const list = fs.existsSync(projects) ? fs.readdirSync(projects).filter((n) => fs.existsSync(timelinePath(path.join(projects, n)))) : [];
      return json(list.map((n) => ({ name: n, changed: fs.statSync(timelinePath(path.join(projects, n))).mtimeMs })).sort((a, b) => b.changed - a.changed));
    }
    if (name === "assets") return json(await (assetList ??= assets().finally(() => setTimeout(() => (assetList = null), 10_000).unref())));
    if (name !== "project") throw new Refused(404, "not found");
    const dir = project(what);
    const log = path.join(dir, "events.jsonl");
    switch (parts[3]) {
      case undefined: return json(snapshot(dir));
      case "edit": {
        if (!changes) throw new Refused(405, "send edits with POST");
        const request = Request.safeParse(await body(req));
        if (!request.success) throw new Refused(400, request.error.issues[0]?.message ?? "not a valid edit");
        // One at a time, so each edit sees the one before it.
        const job = editing.then(() => edit(dir, request.data));
        editing = job.catch(() => {});
        const { problems } = await job.catch((e: Error) => { throw e instanceof Refusal ? new Refused(409, e.message) : e; });
        return json({ problems, project: snapshot(dir) });
      }
      case "storyboard": {
        if (!changes) throw new Refused(405, "send answers with POST");
        const given = Answer.safeParse(await body(req));
        if (!given.success) throw new Refused(400, given.error.issues[0]?.message ?? "not a valid answer");
        try { answer(dir, given.data); } catch (e) { throw new Refused(409, (e as Error).message); }
        return json({ project: snapshot(dir) });
      }
      case "still": {
        if (!/^[0-9a-f]{16}$/.test(parts[4] ?? "")) throw new Refused(404, "not found");
        return sendFile(req, res, stillFile(dir, parts[4]!), "max-age=604800");
      }
      case "hook": {
        if (!readHooks(dir).hooks.includes(parts[4] ?? "")) throw new Refused(404, "not found");
        return sendFile(req, res, hookVideo(dir, parts[4]!));
      }
      case "output": return sendFile(req, res, path.join(dir, "output.mp4"));
      case "source": return sendFile(req, res, readTimeline(dir).source.path);
      case "wave": {
        const clean = path.join(dir, "work/voice.wav");
        const file = fs.existsSync(clean) ? clean : readTimeline(dir).source.path;
        const key = `${file}|${fs.statSync(file).mtimeMs}`;
        if (!waves.has(key)) waves.set(key, pcm(file, 8000).then((s) => {
          const n = Math.min(12_000, Math.max(900, Math.round(s.length / 200))), step = s.length / n;
          return Array.from({ length: n }, (_, i) => { let top = 0; for (let j = Math.floor(i * step); j < (i + 1) * step; j++) top = Math.max(top, Math.abs(s[j] ?? 0)); return Math.round((top / 32768) * 100) / 100; });
        }));
        return json(await waves.get(key));
      }
      case "live": {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
        let offset = 0, seen = "";
        const tick = () => {
          try {
            const next = readEvents(log, offset);
            const restarted = next.offset < offset;
            const first = seen === "";
            offset = next.offset;
            const stamp = [timelinePath(dir), path.join(dir, "output.mp4"), boardFile(dir)].map((f) => fs.statSync(f, { throwIfNoEntry: false })?.mtimeMs ?? 0).join();
            if (stamp !== seen) res.write(`event: project\ndata: ${JSON.stringify(snapshot(dir))}\n\n`);
            seen = stamp;
            if (first || restarted) res.write(`event: history\ndata: ${JSON.stringify(next.events)}\n\n`);
            else if (next.events.length) res.write(`event: events\ndata: ${JSON.stringify(next.events)}\n\n`);
          } catch { /* the file is being replaced; try again on the next tick */ }
        };
        tick();
        const timer = setInterval(tick, 400);
        res.on("close", () => clearInterval(timer));
        return;
      }
      default: throw new Refused(404, "not found");
    }
  };

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e: Error) => {
      if (res.headersSent) return res.destroy();
      res.writeHead(e instanceof Refused ? e.code : 500, { "content-type": "text/plain; charset=utf-8" }).end(e.message);
    });
  });
  await new Promise<void>((ok, fail) => {
    server.once("error", (e: NodeJS.ErrnoException) => fail(e.code === "EADDRINUSE" ? new Error(`port ${port} is in use. Is the studio already open? Otherwise pass --port.`) : e));
    server.listen(port, "127.0.0.1", ok);
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    close: () => new Promise((ok) => { server.close(() => ok()); server.closeAllConnections(); }),
  };
}
