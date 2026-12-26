import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { byteRange, readEvents, startStudio } from "../src/studio.ts";
// @ts-expect-error plain browser script, no types
import { describe as say, isolate, schedule, stateAfter } from "../studio/replay.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "tapehands-studio-"));
const projects = path.join(root, "projects");
let studio: Awaited<ReturnType<typeof startStudio>>;

/** Raw request: fetch would tidy up the bad paths and Host headers we want to send. */
const ask = (url: string, { method = "GET", headers = {} }: { method?: string; headers?: Record<string, string> } = {}) =>
  new Promise<{ code: number; body: string; headers: http.IncomingHttpHeaders }>((ok, fail) => {
    const { port } = new URL(studio.url);
    http.request({ host: "127.0.0.1", port, path: url, method, headers }, (res) => {
      let body = "";
      res.on("data", (d) => (body += d)).on("end", () => ok({ code: res.statusCode!, body, headers: res.headers }));
    }).on("error", fail).end();
  });

beforeAll(async () => {
  fs.mkdirSync(path.join(projects, "one"), { recursive: true });
  fs.writeFileSync(path.join(projects, "one/timeline.json"), "{}");
  fs.writeFileSync(path.join(projects, "one/output.mp4"), "0123456789");
  fs.writeFileSync(path.join(root, "secret.txt"), "secret");
  fs.writeFileSync(path.join(root, "timeline.json"), "{}");
  fs.writeFileSync(path.join(root, "output.mp4"), "secret");
  studio = await startStudio({ projects, port: 0 });
});
afterAll(async () => { await studio.close(); fs.rmSync(root, { recursive: true, force: true }); });

describe("studio server", () => {
  it("serves the page and lists projects", async () => {
    expect((await ask("/")).body).toContain("Tapehands");
    expect(JSON.parse((await ask("/api/projects")).body)).toMatchObject([{ name: "one" }]);
  });
  it("listens on this computer only", () => expect(new URL(studio.url).hostname).toBe("127.0.0.1"));
  it("refuses other host names, other sites and anything but reading", async () => {
    expect((await ask("/api/projects", { headers: { host: "evil.example" } })).code).toBe(403);
    expect((await ask("/api/projects", { headers: { host: "127.0.0.1.evil.example" } })).code).toBe(403);
    expect((await ask("/api/project/one/output", { headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors" } })).code).toBe(403);
    for (const method of ["POST", "PUT", "DELETE"]) expect((await ask("/api/projects", { method })).code).toBe(405);
  });
  it.each(["/api/project/../output", "/api/project/%2e%2e/output", "/api/project/..%2f..%2f/output", "/api/project/./output", "/api/project//output", "/api/project/one%2f..%2f../output",
    "/asset/%2e%2e%2fpackage.json", "/asset/..%5cpackage.json", "/asset/C:%5cWindows%5cwin.ini", "/asset/", "/thumb/%2e%2e%2fpackage.json", "/../package.json", "/studio/../package.json", "/font/__proto__", "/font/constructor", "/asset/a%00.png",
  ])("does not leave its folders: %s", async (url) => {
    const { code, body } = await ask(url);
    expect(code).toBe(404);
    expect(body).not.toContain("secret");
  });
  it("answers a broken address with an error, not a crash", async () => {
    expect((await ask("/api/%E0%A4%A")).code).toBe(400);
    expect((await ask("/")).code).toBe(200);
  });
  it("sends the part of a video the player asks for", async () => {
    const part = await ask("/api/project/one/output", { headers: { range: "bytes=2-4" } });
    expect([part.code, part.body, part.headers["content-range"]]).toEqual([206, "234", "bytes 2-4/10"]);
    expect((await ask("/api/project/one/output", { headers: { range: "bytes=50-" } })).code).toBe(416);
    expect((await ask("/api/project/one/output")).body).toBe("0123456789");
  });
  it("reads ranges", () => {
    expect(byteRange("bytes=-3", 10)).toEqual({ from: 7, to: 9 });
    expect(byteRange("bytes=5-99", 10)).toEqual({ from: 5, to: 9 });
    expect(byteRange("lines=1-2", 10)).toBeNull();
    expect(byteRange("bytes=6-2", 10)).toBeUndefined();
  });
});

describe("reading the log while it grows", () => {
  it("waits for whole lines, skips broken ones and notices a new file", () => {
    const file = path.join(root, "events.jsonl");
    fs.writeFileSync(file, '{"a":1}\nbroken\n{"a":"é');
    const first = readEvents(file, 0);
    expect(first.events).toEqual([{ a: 1 }]);
    fs.appendFileSync(file, '"}\n');
    const next = readEvents(file, first.offset);
    expect(next.events).toEqual([{ a: "é" }]);
    fs.writeFileSync(file, '{"b":1}\n');
    expect(readEvents(file, next.offset).events).toEqual([{ b: 1 }]);
    expect(readEvents(path.join(root, "none"), 0).events).toEqual([]);
  });
});

describe("replay", () => {
  const e = (worker: string, action: string, target = "", detail = {}) => ({ time: "2026-12-26T10:00:00Z", worker, action, target, detail });
  const log = [e("words", "start"), e("words", "transcribe", "phrase 1", { start: 1, end: 3, lang: "fr", words: 5 }), e("words", "write-track", "tracks.words", { items: 5 }), e("words", "mark-stale", "tracks.captions"), e("captions", "start"), e("captions", "error", "", { message: "no words" }), e("render", "start"), e("render", "finish", "", { seconds: 20 })];
  it("shows only what had happened by then", () => {
    expect(stateAfter(log, 0).workers.words).toMatchObject({ status: "waiting", shown: "none" });
    expect(stateAfter(log, 2).workers.words).toMatchObject({ status: "running", shown: "some", ranges: [[1, 3]] });
    expect(stateAfter(log, 3).workers.words).toMatchObject({ status: "ready", shown: "all" });
    expect(stateAfter(log, 4).workers.captions.status).toBe("stale");
    expect(stateAfter(log, 6).workers.captions.status).toBe("failed");
    expect(stateAfter(log, 8).rendered).toBe(true);
  });
  it("keeps the order and fits the time limit", () => {
    const many = Array.from({ length: 600 }, () => log[2]!);
    const { steps, length } = schedule(many, 40_000);
    expect(length).toBeLessThan(42_000);
    expect(steps.every((s: { at: number }, i: number) => i === 0 || s.at >= steps[i - 1].at)).toBe(true);
    expect(schedule([]).length).toBe(0);
  });
  it("survives events it does not know", () => {
    const odd = [e("someone", "new-thing"), e("words", "new-thing"), { worker: "cutter", action: "cut" }];
    expect(() => stateAfter(odd, 3)).not.toThrow();
    for (const x of odd) expect(say(x)).toBeTruthy();
  });
  it("keeps Arabic from reordering the numbers around it", () => expect(isolate('6.1 s "الجزائر", 8.2 s')).toBe('6.1 s "\u2067الجزائر\u2069", 8.2 s'));
});
