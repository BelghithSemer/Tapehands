import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { TOOLS, ROOT, run, tools } from "./tools.ts";
import { python, voiceEnv, voiceReady } from "./narrate.ts";

interface Download { name: string; url: string; sha256: string; to: string; unzip?: boolean; windowsOnly?: boolean }

const DOWNLOADS: Download[] = [
  { name: "FFmpeg 9.1 (119 MB)", url: "https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip", sha256: "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd", to: "ffmpeg", unzip: true, windowsOnly: true },
  { name: "whisper.cpp 1.8.4 for CPU (17 MB)", url: "https://github.com/ggml-org/whisper.cpp/releases/download/v1.8.4/whisper-blas-bin-x64.zip", sha256: "d85e60bdba2dcb35cf42fd07c0cd1481ef6ca631f81872c1f2204ea8cdb7d001", to: "whisper", unzip: true, windowsOnly: true },
  { name: "Whisper large-v3-turbo q5 (574 MB)", url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin", sha256: "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2", to: "models/ggml-large-v3-turbo-q5_0.bin" },
];

async function sha256(file: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest("hex");
}

async function get(d: Download): Promise<void> {
  const target = path.join(TOOLS, d.to);
  if (d.unzip ? fs.existsSync(path.join(target, ".done")) : fs.existsSync(target) && (await sha256(target)) === d.sha256) {
    console.log(`ok        ${d.name}`);
    return;
  }
  console.log(`download  ${d.name}`);
  const file = d.unzip ? path.join(TOOLS, "dl", path.basename(d.url)) : `${target}.part`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const res = await fetch(d.url);
  if (!res.ok || !res.body) throw new Error(`${d.url}: HTTP ${res.status}`);
  await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), fs.createWriteStream(file));
  const actual = await sha256(file);
  if (actual !== d.sha256) {
    fs.rmSync(file);
    throw new Error(`${d.name}: checksum mismatch, the file was deleted. Got ${actual}`);
  }
  if (d.unzip) {
    fs.mkdirSync(target, { recursive: true });
    await run(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), ["-xf", file, "-C", target]);
    fs.writeFileSync(path.join(target, ".done"), d.sha256);
    fs.rmSync(file);
  } else fs.renameSync(file, target);
}

if (process.platform !== "win32") console.log("On macOS and Linux, install ffmpeg and whisper-cpp with your package manager; both must be on PATH.");
await Promise.all(DOWNLOADS.filter((d) => process.platform === "win32" || !d.windowsOnly).map(get));
console.log("checking  Chrome for rendering");
await run(process.execPath, [tools.hyperframes(), "browser", "ensure"], { cwd: ROOT, env: { HYPERFRAMES_NO_TELEMETRY: "1" } });
// Natural voices for reels without a speaker. Only when asked for: npm run setup -- voice
if (process.argv.includes("voice")) {
  if (voiceReady()) console.log("ok        natural voices");
  else {
    console.log("download  natural voices, Kokoro 82M (354 MB) and its Python packages");
    const home = path.join(TOOLS, "voice");
    await run(process.platform === "win32" ? "python" : "python3", ["-m", "venv", home]);
    await run(python(), ["-m", "pip", "install", "--quiet", "--disable-pip-version-check", "kokoro-onnx==0.7.0", "soundfile==0.14.0"]);
    const test = path.join(home, "test.wav");
    await run(process.execPath, [tools.hyperframes(), "tts", "Bonjour", "--voice", "ff_siwis", "--output", test], { env: voiceEnv() });
    fs.rmSync(test);
    fs.writeFileSync(path.join(home, ".done"), new Date().toISOString());
  }
}
console.log(`Ready. FFmpeg: ${tools.ffmpeg()}\nWhisper: ${tools.whisper()}`);
