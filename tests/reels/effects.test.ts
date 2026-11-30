import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { EditEffects, ReelOrder } from "../../src/modules/reel-studio/reel.model.js";
import { mapEffects, NO_EFFECTS, sanitizeScene, zoomFilter } from "../../src/modules/reel-studio/reel-effects.js";
import { render } from "../../src/modules/reel-studio/reel-render.js";
import { closeBrowser } from "../../src/modules/cma-builder/providers/browser/browser-pool.js";

after(() => closeBrowser());

const fx = (over: Partial<EditEffects>): EditEffects => ({ ...NO_EFFECTS, ...over });

test("transitions overlap neighbours and shift later segments earlier", () => {
  const m = mapEffects(fx({ transitions: [{ after: 0, type: "wipeleft", duration: 0.5 }] }), [{ clip: 0, start: 0, end: 4 }, { clip: 0, start: 10, end: 14 }]);
  assert.deepEqual(m.joins, [{ type: "wipeleft", duration: 0.5 }]);
  assert.deepEqual(m.outStarts, [0, 3.5]);
  assert.equal(m.runningTime, 7.5);
});

test("effects anchored to cut-out moments are dropped; others map onto the cut", () => {
  const m = mapEffects(fx({
    sfx: [{ clip: 0, at: 11, sound: "pop" }, { clip: 0, at: 7, sound: "pop" }, { clip: 0, at: 1, sound: "nope" }],
    graphics: [{ clip: 0, start: 12, end: 15, label: "card", html: "<div>hi</div><script>alert(1)</script>" }],
    zooms: [{ clip: 0, start: 1, end: 3, scale: 9, style: "push" }],
  }), [{ clip: 0, start: 0, end: 4 }, { clip: 0, start: 10, end: 14 }]);
  assert.deepEqual(m.sfx, [{ at: 5, sound: "pop" }]); // 11 s in source = 1 s into segment 2, which starts at 4 s
  assert.equal(m.graphics.length, 1);
  assert.equal(m.graphics[0]!.start, 6);
  assert.equal(m.graphics[0]!.end, 8); // clipped to the end of the cut
  assert.ok(!m.graphics[0]!.html.includes("script"));
  assert.equal(m.zooms.get(0)?.[0]?.scale, 1.5); // clamped
});

test("music is skipped with a note when the library is empty", () => {
  process.env.REEL_MUSIC_DIR = "/nonexistent";
  const m = mapEffects(fx({ music: { mood: "upbeat", volume: 0.15 } }), [{ clip: 0, start: 0, end: 4 }]);
  assert.equal(m.music, null);
  assert.match(m.notes[0]!, /music library has no tracks/);
  delete process.env.REEL_MUSIC_DIR;
});

test("scene sanitizer removes scripts, handlers and network URLs", () => {
  const out = sanitizeScene(`<div onclick="x()" style="background:url('https://evil/x.png')">A</div><link rel=stylesheet href=//x><script>1</script>`);
  assert.ok(!/onclick|https|<link|<script/i.test(out));
});

test("zoom filter: push holds after its ramp, punch only during its window", () => {
  assert.equal(zoomFilter(undefined), "");
  const f = zoomFilter([{ a: 1, b: 2, scale: 1.2, style: "push" }, { a: 3, b: 3.5, scale: 1.15, style: "punch" }]);
  assert.match(f, /zoompan=z='if\(between\(it,3\.00,3\.50\),1\.150,if\(between\(it,1\.00,1e9\)/);
});

test("renders a reel with a transition, zoom, animated graphic, music, sound effect and clean-up", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hub-reel-fx-"));
  try {
    const source = join(dir, "source.mp4");
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=360x640:rate=30",
      "-f", "lavfi", "-i", "sine=frequency=300:sample_rate=48000", "-t", "8", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", source]);
    const music = join(dir, "music");
    execFileSync("mkdir", ["-p", music]);
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=660:sample_rate=44100", "-t", "3", join(music, "bed.mp3")]);
    await writeFile(join(music, "manifest.json"), JSON.stringify({ tracks: [{ id: "bed", file: "bed.mp3", mood: "upbeat" }] }));
    process.env.REEL_MUSIC_DIR = music;
    const footage = await readFile(source);
    const outputs = new Map<string, Buffer>();
    const effects: EditEffects = {
      zooms: [{ clip: 0, start: 0.5, end: 2, scale: 1.2, style: "push" }],
      transitions: [{ after: 0, type: "slideleft", duration: 0.5 }],
      graphics: [{ clip: 0, start: 5.2, end: 7.2, label: "step card", html: `<style>@keyframes in{from{transform:translateY(80px);opacity:0}to{transform:none;opacity:1}}</style><div style="position:absolute;left:90px;top:400px;width:900px;padding:40px;border-radius:32px;background:#C9A15A;color:#000;font-size:64px;font-weight:700;animation:in .5s both">Upload → Transcribe → Post</div>` }],
      music: { mood: "upbeat", volume: 0.15 },
      sfx: [{ clip: 0, at: 5.2, sound: "pop" }],
      cleanup: true,
    };
    const io: NonNullable<Parameters<typeof render>[4]> = {
      readObject: async () => new Response(new Uint8Array(footage)),
      downloadDriveClip: async () => { throw new Error("Unexpected Drive access."); },
      transcribe: async () => [{ text: "Hello", start: 0.2, end: 0.8 }],
      plan: async () => ({ segments: [{ clip: 0, start: 0, end: 3 }, { clip: 0, start: 5, end: 8 }], effects }),
      changeVoice: async () => { throw new Error("Unexpected voice change."); },
      speak: async () => { throw new Error("Unexpected speech."); },
      putObject: async (key, body) => { outputs.set(key, body); },
    };
    const order = {
      id: "fx", owner: "agent@example.com", agentName: "Test Agent", tier: "quick", price: 0, free: 1, status: "editing",
      clips: [{ id: "hub:fixture", name: "Fixture", keys: ["fixture"] }],
      options: { endCard: true, captions: true, lengthSec: 15, formats: ["instagram"] },
      payments: [], revisions: [], outputs: [], captionLines: [], legacyCostCredits: 0, deliveryNote: null, timeline: null, effects: null,
      version: 0, generation: 1, notes: null, stage: null, statusNote: null, question: null, answer: null,
      queuedAt: null, pickedUpAt: null, createdAt: new Date(), updatedAt: new Date(),
    } as unknown as ReelOrder;
    const result = await render(order, AbortSignal.timeout(240_000), async () => {}, "fx", io);
    assert.deepEqual(result.notes, []);
    assert.deepEqual(result.effects, effects); // stored for caption-only revisions
    const out = join(dir, "out.mp4");
    await writeFile(out, outputs.get(result.outputs[0]!.key)!);
    const duration = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", out], { encoding: "utf8" }));
    assert.ok(Math.abs(duration - (3 + 3 - 0.5 + 2)) < 0.25, `3 s + 3 s − 0.5 s transition + 2 s end card, got ${duration}`);
    // The gold graphic card is on screen 1 s after it appears (cut time 2.5 + 0.2 + 1 ≈ 3.7 s).
    const px = execFileSync("ffmpeg", ["-v", "error", "-ss", "3.7", "-i", out, "-frames:v", "1", "-vf", "crop=10:10:540:480,scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
    assert.ok(px[0]! > 150 && px[1]! > 110 && px[2]! < 140, `expected the gold card, got rgb(${[...px].join(",")})`);
    // A caption-only revision reuses the cut and its effects without re-planning.
    const second = await render({ ...order, ...result, revisions: [{ kind: "captions", note: "fix", paid: false, edits: [] }] } as unknown as ReelOrder,
      AbortSignal.timeout(240_000), async () => {}, "fx2", { ...io, plan: async () => { throw new Error("Should not re-plan."); } });
    assert.deepEqual(second.effects, effects);
  } finally {
    delete process.env.REEL_MUSIC_DIR;
    await rm(dir, { recursive: true, force: true });
  }
});
