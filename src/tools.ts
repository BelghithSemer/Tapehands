import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Optional: where this copy keeps its projects, assets and tools. Real environment variables win.
const settings = path.join(ROOT, ".env");
if (fs.existsSync(settings)) process.loadEnvFile(settings);
export const TOOLS = process.env.TAPEHANDS_TOOLS ?? path.join(ROOT, ".tools");
const exe = process.platform === "win32" ? ".exe" : "";

function find(name: string, override: string | undefined, bundled: string): string {
  if (override) return override;
  const local = path.join(TOOLS, bundled + exe);
  if (fs.existsSync(local)) return local;
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    const file = path.join(dir, name + exe);
    if (dir && fs.existsSync(file)) return file;
  }
  throw new Error(`${name} was not found. Run "npm run setup" in ${ROOT}.`);
}

const FF = "ffmpeg/ffmpeg-9.1-essentials_build/bin/";
export const tools = {
  ffmpeg: () => find("ffmpeg", process.env.TAPEHANDS_FFMPEG, `${FF}ffmpeg`),
  ffprobe: () => find("ffprobe", process.env.TAPEHANDS_FFPROBE, `${FF}ffprobe`),
  whisper: () => find("whisper-cli", process.env.TAPEHANDS_WHISPER, "whisper/Release/whisper-cli"),
  model: () => {
    const file = process.env.TAPEHANDS_MODEL ?? path.join(TOOLS, "models", "ggml-large-v3-turbo-q5_0.bin");
    if (!fs.existsSync(file)) throw new Error(`Whisper model not found at ${file}. Run "npm run setup".`);
    return file;
  },
  hyperframes: () => path.join(ROOT, "node_modules", "hyperframes", "bin", "hyperframes.mjs"),
};

export interface RunResult { stdout: Buffer; stderr: string }

export function run(cmd: string, args: string[], opts: { cwd?: string; env?: Record<string, string>; echo?: boolean } = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, env: { ...process.env, ...opts.env }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let err = "";
    child.stdout.on("data", (d: Buffer) => { out.push(d); if (opts.echo) process.stderr.write(d); });
    child.stderr.on("data", (d: Buffer) => { err += d.toString(); if (opts.echo) process.stderr.write(d); });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve({ stdout: Buffer.concat(out), stderr: err });
      else reject(new Error(`${path.basename(cmd)} failed (exit ${code})\n${(err || Buffer.concat(out).toString()).slice(-2500)}`));
    });
  });
}

export const ffmpeg = (args: string[], cwd?: string) =>
  run(tools.ffmpeg(), ["-hide_banner", "-nostdin", "-y", ...args], cwd ? { cwd } : {});

export interface Probe { duration: number; width: number; height: number; fps: number; hdr: boolean; hasAudio: boolean; faceless: boolean }

export async function probe(file: string): Promise<Probe> {
  const { stdout } = await run(tools.ffprobe(), ["-v", "error", "-show_format", "-show_streams", "-of", "json", file]);
  const info = JSON.parse(stdout.toString()) as { format: { duration?: string }; streams: Record<string, any>[] };
  const v = info.streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  const hasAudio = info.streams.some((s) => s.codec_type === "audio");
  if (!v && hasAudio) return { duration: Number(info.format.duration), width: 1080, height: 1920, fps: 30, hdr: false, hasAudio, faceless: true };
  if (!v) throw new Error(`${file} has no video or sound`);
  const [n, d] = String(v.avg_frame_rate).split("/").map(Number);
  const rotation = Math.abs(Number(v.side_data_list?.find((s: any) => s.rotation !== undefined)?.rotation ?? 0)) % 180;
  const [width, height] = rotation === 90 ? [v.height, v.width] : [v.width, v.height];
  return {
    duration: Number(info.format.duration ?? v.duration),
    width, height,
    fps: n && d ? n / d : 30,
    hdr: ["arib-std-b67", "smpte2084"].includes(v.color_transfer),
    hasAudio,
    faceless: false,
  };
}

/** Decode to mono 16-bit samples, lined up so sample 0 is source time 0. */
export async function pcm(file: string, rate = 16000): Promise<Int16Array> {
  const { stdout } = await run(tools.ffmpeg(), ["-hide_banner", "-nostdin", "-v", "error", "-i", file, "-map", "0:a:0", "-af", `aresample=${rate}:async=1:first_pts=0`, "-ac", "1", "-f", "s16le", "-"]);
  return new Int16Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + (stdout.length & ~1)));
}

export function wav(samples: Int16Array, rate = 16000): Buffer {
  const head = Buffer.alloc(44);
  const bytes = samples.length * 2;
  head.write("RIFF", 0); head.writeUInt32LE(36 + bytes, 4); head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write("data", 36); head.writeUInt32LE(bytes, 40);
  return Buffer.concat([head, Buffer.from(samples.buffer, samples.byteOffset, bytes)]);
}

/** Put a finished file in place of the old one. Windows refuses for a moment while a virus scanner or a player reads it. */
export function replaceFile(from: string, to: string): void {
  for (let tries = 0; ; tries++) {
    try { return fs.renameSync(from, to); } catch (e) {
      if (tries >= 40 || !["EPERM", "EACCES", "EBUSY"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}
