// Studio transition previews (burn, page turn, spin…) from the same browser renderer the reel uses.
// Usage: npx tsx reel-assets/previews/make-studio-previews.ts <a.mp4> <b.mp4> <outDir>   (called by make-previews.sh)
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeBrowser } from "../../src/modules/cma-builder/providers/browser/browser-pool.js";
import { renderStudioTransition, STUDIO_TRANSITIONS } from "../../src/modules/reel-studio/reel-studio-transitions.js";

const [aFile, bFile, out] = process.argv.slice(2) as [string, string, string];
const tmp = mkdtempSync(join(tmpdir(), "studio-previews-"));
const ff = (args: string[]) => execFileSync("ffmpeg", ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...args]);
const frames = (file: string, from: number, prefix: string) => {
  ff(["-ss", String(from), "-i", file, "-vf", "fps=30", "-frames:v", "18", "-q:v", "3", join(tmp, `${prefix}-%02d.jpg`)]);
  return readdirSync(tmp).filter(f => f.startsWith(`${prefix}-`)).sort().map(f => readFileSync(join(tmp, f)));
};
const a = frames(aFile, 0.9, "a"), b = frames(bFile, 0, "b");
try {
  for (const type of STUDIO_TRANSITIONS) {
    const mixed = await renderStudioTransition(type, a, b, { width: 360, height: 640 }, AbortSignal.timeout(120_000));
    mixed.forEach((f, i) => writeFileSync(join(tmp, `m-${String(i).padStart(2, "0")}.jpg`), f));
    // 0.9 s of A, the transition, 0.4 s of B: the same rhythm as the xfade previews.
    ff(["-i", aFile, "-framerate", "30", "-i", join(tmp, "m-%02d.jpg"), "-i", bFile, "-filter_complex",
      "[0:v]trim=0:0.9,setpts=PTS-STARTPTS,fps=30,format=yuv420p[x];[1:v]fps=30,format=yuv420p[y];[2:v]trim=0.6:1.0,setpts=PTS-STARTPTS,fps=30,format=yuv420p[z];[x][y][z]concat=n=3:v=1:a=0",
      "-an", "-c:v", "libx264", "-crf", "30", "-preset", "veryfast", "-movflags", "+faststart", join(out, `${type}.mp4`)]);
    console.log(type);
  }
} finally {
  await closeBrowser();
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(0);
