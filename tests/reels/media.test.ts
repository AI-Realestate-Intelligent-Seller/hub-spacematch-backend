import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { closeBrowser } from "../../src/modules/cma-builder/providers/browser/browser-pool.js";
import { mapEffects, NO_EFFECTS } from "../../src/modules/reel-studio/reel-effects.js";
import { effectPicksSchema, resolvePicks, shiftForTrims } from "../../src/modules/reel-studio/reel-picks.js";
import { render, testRenderIo } from "../../src/modules/reel-studio/reel-render.js";
import { assetKindOf, placeBody, uploadBody } from "../../src/modules/reel-studio/reel.service.js";
import type { ReelOrder } from "../../src/modules/reel-studio/reel.model.js";

after(() => closeBrowser());

test("uploads accept photos (not SVG) besides video and audio", () => {
  const ok = (mimeType: string) => uploadBody.safeParse({ name: "x", size: 10, mimeType }).success;
  assert.ok(ok("image/jpeg") && ok("image/png") && ok("image/webp") && ok("audio/mpeg") && ok("video/mp4"));
  assert.ok(!ok("image/svg+xml"));
  assert.deepEqual(["video/mp4", "audio/mpeg", "image/png"].map(assetKindOf), ["video", "audio", "image"]);
});

test("a media pick shows an uploaded photo or clip full-screen where placed", () => {
  const picks = effectPicksSchema.parse([{ kind: "media", asset: "hub:abc", seconds: 3, fit: "cover", motion: "kenburns", hint: "when I talk about the parks", placement: { at: "start" } }]);
  assert.ok(!effectPicksSchema.safeParse([{ kind: "media", asset: "../etc", placement: { at: "start" } }]).success);
  const r = resolvePicks(picks, [{ clip: 0, start: 0, end: 10 }]);
  assert.deepEqual(r.effects.media?.map(m => [m.clip, m.start, m.end, m.asset, m.motion]), [[0, 0.3, 3.3, "hub:abc", "kenburns"]]);
  const fx = mapEffects({ ...NO_EFFECTS, media: r.effects.media }, [{ clip: 0, start: 0, end: 10 }]);
  assert.deepEqual(fx.media.map(m => [m.start, m.end, m.asset]), [[0.3, 3.3, "hub:abc"]]);
});

test("set times in a trimmed clip move with the trim", () => {
  const picks = effectPicksSchema.parse([{ kind: "zoom", style: "push", strength: "medium", placement: { at: "custom", clip: 0, t: 5, also: [{ clip: 1, t: 2 }] } }]);
  const shifted = shiftForTrims(picks, [{ trim: { start: 2, end: 9 } }, {}]);
  const p = shifted[0]!.placement as Extract<typeof shifted[0]["placement"], { at: "custom" }>;
  assert.deepEqual([p.t, p.also![0]!.t], [3, 2]);
});

test("orders take a soundtrack and per-clip sound and trim", () => {
  const base = {
    requestId: "11111111-1111-4111-8111-111111111111", tier: "quick",
    options: { title: "t", purpose: "meet", style: "trending", palette: "black_gold", renderStyle: { font: "sans", weight: 700, upper: false, caption: "line", motion: "calm", bg: "#000000", accent: "#111111", text: "#ffffff" },
      logo: false, headshot: false, nameBar: false, endCard: false, captions: false, pace: "normal", music: "none", cta: "none", broll: [], formats: ["instagram"], lengthSec: 15,
      soundtrack: { source: "library", track: "upbeat-1", volume: 0.3 } },
    clips: [{ id: "hub:a1", audio: "mute", volume: 1.2, trim: { start: 1, end: 6 } }],
  };
  const parsed = placeBody.safeParse(base);
  assert.ok(parsed.success, JSON.stringify(parsed.error?.issues));
  assert.ok(!placeBody.safeParse({ ...base, clips: [{ id: "hub:a1", trim: { start: 5, end: 4 } }] }).success);
  assert.ok(!placeBody.safeParse({ ...base, options: { ...base.options, soundtrack: { source: "upload", asset: "x", volume: 0.3 } } }).success);
});

test("trimmed, muted clip with an uploaded soundtrack and a full-screen photo at the start", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hub-reel-media-"));
  try {
    const run = (args: string[]) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args]);
    run(["-f", "lavfi", "-i", "testsrc2=size=360x640:rate=30:duration=6", "-f", "lavfi", "-i", "sine=frequency=500:sample_rate=48000:duration=6",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", join(dir, "clip.mp4")]);
    run(["-f", "lavfi", "-i", "color=c=red:size=800x600", "-frames:v", "1", join(dir, "photo.png")]);
    run(["-f", "lavfi", "-i", "sine=frequency=300:sample_rate=44100:duration=8", "-c:a", "libmp3lame", join(dir, "music.mp3")]);
    const files: Record<string, Buffer> = { clip: await readFile(join(dir, "clip.mp4")), photo: await readFile(join(dir, "photo.png")), music: await readFile(join(dir, "music.mp3")) };
    const out = join(dir, "out.mp4");
    const io: NonNullable<Parameters<typeof render>[4]> = {
      readObject: async key => new Response(new Uint8Array(files[key]!)),
      downloadDriveClip: async () => { throw new Error("Unexpected Drive access."); },
      transcribe: async () => { throw new Error("A muted clip is not transcribed."); },
      plan: testRenderIo.plan,
      changeVoice: async () => { throw new Error("Unexpected voice change."); },
      speak: async () => { throw new Error("Unexpected speech."); },
      putObject: async (key, body) => { if (!key.includes("preview")) await writeFile(out, body); },
    };
    const order: ReelOrder = {
      id: "media", owner: "agent@example.com", agentName: "Test Agent", tier: "quick", price: 0, free: 1, status: "editing",
      clips: [{ id: "hub:c", name: "Clip", keys: ["clip"], audio: "mute", trim: { start: 1, end: 5 } }],
      options: { captions: false, lengthSec: 0, formats: ["instagram"],
        soundtrack: { source: "upload", asset: "hub:m", volume: 0.5 },
        media: { "hub:m": { keys: ["music"], mimeType: "audio/mpeg", name: "music.mp3" }, "hub:p": { keys: ["photo"], mimeType: "image/png", name: "photo.png" } },
        effectPicks: [{ kind: "media", asset: "hub:p", seconds: 2, motion: "none", placement: { at: "start" } }] },
      payments: [], revisions: [], outputs: [], captionLines: [], legacyCostCredits: 0, deliveryNote: null,
      timeline: null, effects: null, version: 0, generation: 1, notes: null, stage: null, statusNote: null, question: null,
      answer: null, queuedAt: null, pickedUpAt: null, createdAt: new Date(), updatedAt: new Date(),
    };
    await render(order, AbortSignal.timeout(300_000), async () => {}, "media", io);
    const seconds = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", out]).toString());
    assert.ok(Math.abs(seconds - 4) < 0.3, `trimmed to 4 s, got ${seconds}`);
    const px = [...execFileSync("ffmpeg", ["-v", "error", "-ss", "1.2", "-i", out, "-frames:v", "1", "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"])];
    assert.ok(px[0]! > 180 && px[1]! < 80 && px[2]! < 80, `photo on screen at 1.2 s, got ${px}`);
    const vol = spawnSync("ffmpeg", ["-v", "info", "-i", out, "-af", "volumedetect", "-vn", "-f", "null", "-"]).stderr.toString();
    const mean = Number(/mean_volume: (-?[\d.]+) dB/.exec(vol)?.[1]);
    assert.ok(mean > -40, `music is audible, mean ${mean} dB`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the music library lists tracks with a listen link", async () => {
  const { musicTracks } = await import("../../src/modules/reel-studio/reel.service.js");
  const tracks = musicTracks();
  assert.ok(tracks.length >= 1);
  assert.match(tracks[0]!.url, /^\/api\/v1\/reel-studio\/music\/[\w-]+$/);
  assert.ok(tracks[0]!.title && tracks[0]!.mood);
});

test("a revision from the modal keeps the agent's photos and clips (the modal doesn't edit them yet)", async () => {
  const { acceptEditedEffects } = await import("../../src/modules/reel-studio/reel-picks.js");
  const media = [{ clip: 0, start: 1, end: 4, asset: "hub:p", fit: "cover" as const, motion: "kenburns" as const, label: "Photo or clip", source: "pick" as const }];
  const out = acceptEditedEffects({ sfx: [] }, { ...NO_EFFECTS, media }, [{ clip: 0, start: 0, end: 10 }]);
  assert.deepEqual(out.media, media);
});
