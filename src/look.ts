import { z } from "zod";

const hex = z.string().regex(/^#[0-9a-f]{6}$/i, { message: "use a colour like #1d1a16" });

/** The colours and shapes of a reel. The default is the Paper look; a brand replaces what it needs. */
export const Look = z.strictObject({
  light: hex.default("#efe5d2"),
  dark: hex.default("#1d1a16"),
  bold: hex.default("#d8401f"),
  /** Text on light and on dark. Sheets, strips and captions are `paper` with `ink` on them. */
  ink: hex.default("#1d1a16"),
  paper: hex.default("#fffcf4"),
  accent: hex.default("#d8401f"),
  accentOnDark: hex.default("#ff7a52"),
  textOnBold: hex.default("#fffcf4"),
  font: z.enum(["serif", "sans"]).default("serif"),
  edges: z.enum(["torn", "clean"]).default("torn"),
  /** "top" puts captions above the pictures, so they never cover a screenshot. For reels without a speaker. */
  captions: z.enum(["low", "top"]).default("low"),
});
export type Look = z.infer<typeof Look>;
export const lookOf = (params: Record<string, unknown>): Look => Look.parse(params.look ?? {});

export const TONES = ["light", "dark", "bold"] as const;
export type Tone = (typeof TONES)[number];
