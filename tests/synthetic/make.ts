/** Builds samples/synthetic.mp4 plus the true start time of every word. Windows only. */
import path from "node:path";
import { ffmpeg, ROOT, run } from "../../src/tools.ts";

const at = (f: string) => path.join(ROOT, "samples", f);
await run("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(ROOT, "tests/synthetic/speak.ps1"), "-Wav", at("synthetic.wav"), "-Json", at("synthetic.words.json")]);
// Quiet room noise under the voice, and the source time burned into every frame.
await ffmpeg([
  "-i", at("synthetic.wav"),
  "-f", "lavfi", "-i", "anoisesrc=color=pink:amplitude=0.006:sample_rate=48000:seed=7",
  "-f", "lavfi", "-i", "gradients=s=1080x1920:r=30:c0=0x33424f:c1=0x8a6a52:x0=0:y0=0:x1=1080:y1=1920:speed=0.01:seed=3",
  "-filter_complex",
  "[0:a]aresample=48000,volume=0.5[v];[v][1:a]amix=inputs=2:duration=first:normalize=0[a];" +
  "[2:v]drawbox=x=340:y=420:w=400:h=520:color=0xc99b7d:t=fill,drawbox=x=220:y=940:w=640:h=980:color=0x2b3a55:t=fill," +
  "drawtext=fontfile='C\\:/Windows/Fonts/consola.ttf':text='src %{pts\\:flt}':fontsize=64:fontcolor=white:x=(w-tw)/2:y=640[o]",
  "-map", "[o]", "-map", "[a]", "-shortest", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", at("synthetic.mp4"),
]);
console.log("samples/synthetic.mp4 ready");
