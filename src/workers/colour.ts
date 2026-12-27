import type { Grade, Timeline } from "../timeline.ts";
import { run, tools } from "../tools.ts";

const W = 48, H = 84;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round = (v: number) => Math.round(v * 1000) / 1000;
export const TONEMAP = "zscale=t=linear:npl=203,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,";

export interface Look { exposure: number; warmth: number; contrast: number; saturation: number }

/**
 * Work out one grade for the whole clip from small sample frames (RGB, 0-255).
 * Corrections are deliberately limited: a dark or warm scene should stay itself.
 */
export function gradeFor(rgb: Uint8Array, look: Look): Grade["props"] {
  const luma: number[] = [];
  const peak: number[] = [];
  const neutral = [0, 0, 0];
  let neutrals = 0;
  for (let i = 0; i + 2 < rgb.length; i += 3) {
    const [r, g, b] = [rgb[i]! / 255, rgb[i + 1]! / 255, rgb[i + 2]! / 255];
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const top = Math.max(r, g, b);
    luma.push(y);
    peak.push(top);
    // Greys show the colour of the light. Warm tones may be skin, so they must be nearly
    // grey to count; bluish or greenish ones may be a grey wall under bad light.
    const limit = r >= g && g >= b ? 0.18 : 0.42;
    if (y > 0.12 && y < 0.92 && (top - Math.min(r, g, b)) / top < limit) {
      neutral[0]! += r; neutral[1]! += g; neutral[2]! += b;
      neutrals++;
    }
  }
  luma.sort((a, b) => a - b);
  peak.sort((a, b) => a - b);
  const at = (p: number) => luma[Math.floor((luma.length - 1) * p)] ?? 0.5;

  let [red, green, blue] = [1, 1, 1];
  if (neutrals > luma.length * 0.04) {
    const mean = (neutral[0]! + neutral[1]! + neutral[2]!) / 3;
    // A slight tint is just the room. Correct 70% of whatever goes beyond it, at most 14% per channel.
    const cast = (Math.max(...neutral) - Math.min(...neutral)) / mean;
    const share = 0.7 * clamp((cast - 0.05) / 0.1, 0, 1);
    [red, green, blue] = neutral.map((v) => clamp(1 + (mean / v - 1) * share, 0.86, 1.14)) as [number, number, number];
  }
  red *= 1 + look.warmth * 0.05;
  blue *= 1 - look.warmth * 0.05;

  const black = clamp(at(0.01) * 0.5, 0, 0.04);
  // Measured on the brightest channel, so no single colour clips and white walls keep their texture.
  const white = clamp(peak[Math.floor((peak.length - 1) * 0.998)]! * Math.max(red, green, blue) + 0.03, 0.85, 1);
  const middle = clamp((at(0.5) - black) / (white - black), 0.05, 0.95);
  // Move the middle tone half of the way to a comfortable level.
  const goal = middle + (0.42 - middle) * 0.5;
  // A bright wall raises the middle without the face being too bright, so barely darken.
  const gamma = clamp(Math.log(middle) / Math.log(goal), 0.97, 1.35) * 2 ** (look.exposure * 0.5);
  return {
    red: round(red), green: round(green), blue: round(blue), black: round(black), white: round(white),
    gamma: round(clamp(gamma, 0.5, 2)), contrast: round(1 + look.contrast * 0.15), saturation: round(look.saturation),
  };
}

export function gradeFilter(g: Grade["props"]): string {
  const levels = ["r", "g", "b"].map((c) => `${c}imin=${g.black}:${c}imax=${g.white}`).join(":");
  return `format=gbrp,colorchannelmixer=rr=${g.red}:gg=${g.green}:bb=${g.blue},colorlevels=${levels},format=yuv444p,eq=gamma=${g.gamma}:contrast=${g.contrast}:saturation=${g.saturation}`;
}

/** Removes a green screen: how much greener than red and blue a pixel is, so shade and light on the cloth do not matter. */
export const KEY = "split[c][k];[k]format=gbrp,colorchannelmixer=rr=-0.5:rg=1:rb=-0.5:gr=-0.5:gg=1:gb=-0.5:br=-0.5:bg=1:bb=-0.5,format=gray,lut=y='clip(255-(val-16)*255/26,0,255)',gblur=sigma=0.6[m];[c]despill=green:mix=0.5:expand=0[d];[d][m]alphamerge";

/** Share of the left, right and top edge that is green cloth, over all samples. */
export function greenShare(rgb: Uint8Array): number {
  let edge = 0, green = 0;
  for (let i = 0; i + 2 < rgb.length; i += 3) {
    const p = (i / 3) % (W * H), x = p % W, y = Math.floor(p / W);
    // The lower half of the sides is usually arms and clothes.
    if (!(y < 4 || (y < H / 2 && (x < 4 || x >= W - 4)))) continue;
    edge++;
    if (rgb[i + 1]! - (rgb[i]! + rgb[i + 2]!) / 2 > 34) green++;
  }
  return edge ? round(green / edge) : 0;
}

export async function colour(t: Timeline, params: Record<string, unknown>): Promise<Grade[]> {
  if (t.source.faceless) return [];
  const every = Math.max(0.5, t.duration / 24);
  const { stdout } = await run(tools.ffmpeg(), ["-hide_banner", "-nostdin", "-v", "error", "-i", t.source.path, "-map", "0:v:0", "-vf", `fps=1/${every.toFixed(3)},${t.source.hdr ? TONEMAP : ""}scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},format=rgb24`, "-f", "rawvideo", "-"]);
  if (!stdout.length) throw new Error("no frames could be read for colour");
  const n = (key: string, fallback: number, lo: number, hi: number) => clamp(Number(params[key] ?? fallback), lo, hi);
  params.green = greenShare(stdout);
  const look = { exposure: n("exposure", 0, -2, 2), warmth: n("warmth", 0, -2, 2), contrast: n("contrast", 0.3, -2, 2), saturation: n("saturation", 1.06, 0, 2) };
  return [{ id: "grade", start: 0, end: t.duration, type: "grade", props: gradeFor(stdout, look) }];
}
