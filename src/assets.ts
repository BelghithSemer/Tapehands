import fs from "node:fs";
import path from "node:path";
import { probe } from "./tools.ts";

export const ASSETS = path.resolve(process.env.TAPEHANDS_ASSETS ?? "assets");
const KINDS: Record<string, string> = { ".jpg": "image", ".jpeg": "image", ".png": "image", ".webp": "image", ".mp4": "clip", ".mov": "clip", ".webm": "clip", ".wav": "sound", ".mp3": "sound", ".m4a": "sound", ".ogg": "sound", ".flac": "sound" };

/** True when a SOURCES.md beside the file, or above it inside assets/, names it. */
export function hasLicence(file: string, root = ASSETS): boolean {
  const name = path.basename(file).toLowerCase();
  for (let dir = path.dirname(path.join(root, file)); dir.startsWith(root); dir = path.dirname(dir)) {
    const note = path.join(dir, "SOURCES.md");
    if (fs.existsSync(note) && fs.readFileSync(note, "utf8").toLowerCase().includes(name)) return true;
  }
  return false;
}

export interface Asset { file: string; kind: string; size: string; licensed: boolean }

export async function assets(): Promise<Asset[]> {
  if (!fs.existsSync(ASSETS)) return [];
  const files = fs.readdirSync(ASSETS, { recursive: true, encoding: "utf8" }).map((f) => f.replaceAll("\\", "/")).filter((f) => KINDS[path.extname(f).toLowerCase()]).sort();
  return Promise.all(files.map(async (file) => {
    const kind = KINDS[path.extname(file).toLowerCase()]!;
    const p = await probe(path.join(ASSETS, file)).catch(() => null);
    const size = !p ? "unreadable" : kind === "image" ? `${p.width}x${p.height}` : kind === "clip" ? `${p.width}x${p.height} ${p.duration.toFixed(1)}s` : `${p.duration.toFixed(1)}s`;
    return { file, kind, size, licensed: hasLicence(file) };
  }));
}

export async function listAssets(): Promise<string[]> {
  return (await assets()).map((a) => `${a.kind.padEnd(6)} ${a.file.padEnd(40)} ${a.size}${a.licensed ? "" : "  (no source listed)"}`);
}
