import fs from "node:fs";
type P = Record<string, unknown>;
const J = "jupiter/";
const broll: P[] = [], graphics: P[] = [], music: P[] = [];
const img = (at: string, until: string | undefined, file: string, props: P, type = "image") => broll.push({ type, at, ...(until && { until }), props: { file: J + file, ...props } });
const g = (type: string, at: string, until: string | undefined, props: P) => graphics.push({ type, at, ...(until && { until }), props });
const sfx = (at: string, name: string, gain: number, delay = -0.12) => music.push({ type: "sfx", at, props: { file: `sound/${name}.wav`, gain, delay } });
const W = { this: "w0001:This", day: "w0006:day", only: "w0007:lasts", you: "w0011:You", eleven: "w0015:11", its: "w0019:Its", wider: "w0026:wider", and: "w0031:And", raging: "w0035:raging", more: "w0037:more", in: "w0042:In", year: "w0043:1610,", galileo: "w0044:Galileo", all: "w0050:All", small: "w0055:small", so: "w0057:So", tonight: "w0058:tonight", look: "w0059:look" };

// 1. Day
img(W.this, W.you, "jupiter-spin.mp4", { x: 540, y: 1480, w: 1160, shape: "circle", enter: "rise", layer: 1 }, "clip");
g("title", W.this, W.day, { x: 540, y: 560, w: 940, text: "This is\n*Jupiter*", size: 210, enter: "drop", layer: 5 });
g("title", W.day, W.you, { x: 540, y: 390, w: 940, text: "One day lasts", size: 112, enter: "left", rotate: -2, layer: 5 });
g("count", W.only, W.you, { x: 540, y: 660, w: 1000, from: 24, to: 10, suffix: "h", size: 390, seconds: 0.55, enter: "pop", layer: 5 });
// 2. Width
img(W.you, W.its, "globe.jpg", { x: 540, y: 1640, w: 1240, ratio: 0.5, rotate: -3, enter: "rise", move: "zoom-in", crop: { x: 0.65, y: 0.6, zoom: 1.6 }, layer: 0 });
img(W.you, W.its, "jupiter.png", { x: 540, y: 750, w: 740, shape: "circle", enter: "pop", layer: 1 });
g("row", W.eleven, W.its, { x: 540, y: 750, w: 740, file: J + "earth.png", count: 11, every: 0.09, layer: 3 });
g("title", W.you, W.its, { x: 540, y: 315, w: 940, text: "*11* Earths wide", size: 116, enter: "drop", layer: 5 });
// 3. Spot
img(W.its, W.and, "spot.jpg", { x: 540, y: 1650, w: 1240, ratio: 0.52, rotate: 3, enter: "rise", move: "zoom-in", crop: { x: 0.6, y: 0.5, zoom: 1.2 }, layer: 0 });
img(W.its, W.and, "juno.jpg", { x: 540, y: 755, w: 960, ratio: 0.8, rotate: -2, enter: "right", crop: { x: 0.16, y: 0.07, zoom: 1.8 }, layer: 1 });
img(W.wider, W.and, "earth.png", { x: 540, y: 755, w: 429, shape: "circle", enter: "drop", layer: 3 });
g("title", W.its, W.wider, { x: 540, y: 305, w: 960, text: "The Great *Red* Spot", size: 98, enter: "left", layer: 5 });
g("title", W.wider, W.and, { x: 540, y: 305, w: 960, text: "*Wider* than Earth", size: 104, enter: "left", layer: 5 });
// 4. Age
img(W.and, W.in, "globe.jpg", { x: 540, y: 1640, w: 1240, ratio: 0.5, rotate: 2, enter: "rise", move: "zoom-out", crop: { x: 0.3, y: 0.35, zoom: 1.6 }, layer: 0 });
img(W.and, W.in, "storm.mp4", { x: 540, y: 805, w: 1000, ratio: 0.6, from: 3.4, rotate: 2, enter: "left", layer: 1 }, "clip");
g("count", W.more, W.in, { x: 540, y: 370, w: 1000, from: 0, to: 100, suffix: "+ years", size: 168, enter: "pop", layer: 5 });
g("title", W.and, W.more, { x: 540, y: 370, w: 940, text: "Still *raging*", size: 140, enter: "drop", layer: 5 });
// 5. Moons
img(W.in, W.all, "jupiter-spin.mp4", { x: 540, y: 1680, w: 1100, shape: "circle", enter: "rise", layer: 0 }, "clip");
g("title", W.in, W.galileo, { x: 540, y: 640, w: 1000, text: "1610", size: 400, enter: "pop", layer: 5 });
g("title", W.galileo, W.all, { x: 540, y: 315, w: 940, text: "Galileo's *4* moons", size: 104, enter: "drop", layer: 5 });
[["Io", "io", 320, 545, 236], ["Europa", "europa", 765, 545, 202], ["Ganymede", "ganymede", 320, 860, 340], ["Callisto", "callisto", 765, 860, 312]].forEach(([name, file, x, y, w], k) => {
  img("w0045:spotted", W.all, `${file}.png`, { x, y, w, shape: "circle", enter: "pop", delay: k * 0.13, layer: 2 });
  g("label", "w0045:spotted", W.all, { x, y: (y as number) + (w as number) / 2 - 4, w: 400, text: name, size: 38, enter: "pop", delay: k * 0.13 + 0.08, layer: 4, rotate: k % 2 ? 2 : -2 });
  sfx("w0045:spotted", "pop", -11, k * 0.13 - 0.08);
});
// 6. Telescope
img(W.all, W.so, "eyepiece.png", { x: 540, y: 740, w: 720, shape: "circle", enter: "pop", move: "spin", layer: 1 });
img(W.all, W.so, "globe.jpg", { x: 540, y: 1650, w: 1240, ratio: 0.5, rotate: -2, enter: "rise", move: "zoom-in", crop: { x: 0.65, y: 0.6, zoom: 1.6 }, layer: 0 });
g("title", W.all, W.so, { x: 540, y: 310, w: 960, text: "A *small* telescope", size: 104, enter: "drop", layer: 5 });
g("label", W.small, W.so, { x: 540, y: 1040, w: 700, text: "Roughly his view", size: 46, enter: "pop", rotate: -2, layer: 4 });
// 7. Look up
img(W.so, undefined, "jupiter-spin.mp4", { x: 540, y: 1480, w: 1160, shape: "circle", enter: "rise", layer: 1 }, "clip");
g("title", W.so, undefined, { x: 540, y: 380, w: 940, text: "Tonight,", size: 130, enter: "left", rotate: -2, layer: 5 });
g("title", W.look, undefined, { x: 540, y: 610, w: 1040, text: "look *up.*", size: 218, enter: "pop", layer: 5 });

music.push({ type: "music", at: W.this, props: { file: "sound/drift.wav", gain: -9 } });
for (const at of [W.this, W.you, W.its, W.and, W.in, W.all, W.so]) sfx(at, "swish", -9, -0.2);
for (const at of [W.only, W.wider, W.more, W.look]) sfx(at, "thud", -8, 0);
for (let k = 0; k < 11; k++) sfx(W.eleven, "pop", -17, k * 0.09 - 0.1);
fs.writeFileSync(new URL("jupiter.plan.json", import.meta.url), JSON.stringify({ broll, graphics, music }, null, 1));
