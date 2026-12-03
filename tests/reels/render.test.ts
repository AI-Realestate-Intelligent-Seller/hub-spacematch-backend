import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { closeBrowser } from "../../src/modules/cma-builder/providers/browser/browser-pool.js";
import type { ReelOrder } from "../../src/modules/reel-studio/reel.model.js";
import { render, testRenderIo } from "../../src/modules/reel-studio/reel-render.js";

after(() => closeBrowser());

test("renders a branded reel, reuses vertical output, and applies caption edits on the same timeline", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hub-reel-test-"));
  try {
    const source = join(dir, "source.mp4");
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=360x640:rate=30",
      "-f", "lavfi", "-i", "sine=frequency=500:sample_rate=48000", "-t", "3", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", source]);
    const footage = await readFile(source);
    const outputs = new Map<string, Buffer>();
    let plans = 0;
    const io: NonNullable<Parameters<typeof render>[4]> = {
      readObject: async () => new Response(new Uint8Array(footage)),
      downloadDriveClip: async () => { throw new Error("Unexpected Drive access."); },
      transcribe: async () => [{ text: "Welcome home", start: 0.15, end: 1 }],
      plan: async (...args) => { plans++; return testRenderIo.plan(...args); },
      changeVoice: async () => { throw new Error("Unexpected voice change."); },
      speak: async () => { throw new Error("Unexpected speech."); },
      putObject: async (key, body) => { outputs.set(key, body); },
    };
    const order: ReelOrder = {
      id: "fixture", owner: "agent@example.com", agentName: "Test Agent", tier: "quick", price: 0, free: 1,
      status: "editing", clips: [{ id: "hub:fixture", name: "Fixture", keys: ["fixture"] }],
      options: { title: "Welcome home", logo: true, nameBar: true, endCard: true, captions: true, lengthSec: 15, formats: ["instagram", "tiktok", "fb_feed", "youtube"] },
      payments: [], revisions: [], outputs: [], captionLines: [], legacyCostCredits: 0, deliveryNote: null,
      timeline: null, version: 0, generation: 1, notes: null, stage: null, statusNote: null, question: null,
      answer: null, queuedAt: null, pickedUpAt: null, createdAt: new Date(), updatedAt: new Date(),
    };
    const stages: string[] = [];
    const first = await render(order, AbortSignal.timeout(120_000), async stage => { stages.push(stage); }, "first", io);
    assert.equal(first.outputs.length, 4);
    assert.equal(outputs.size, 4);
    assert.ok(first.outputs[0]?.previewKey);
    const preview = outputs.get(first.outputs[0].previewKey);
    assert.ok(preview);
    const previewPath = join(dir, "preview.mp4");
    await writeFile(previewPath, preview);
    const dimensions = execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height",
      "-of", "csv=p=0", previewPath], { encoding: "utf8" });
    assert.equal(dimensions.trim(), "360,640");
    assert.equal(first.outputs[0]?.key, first.outputs[1]?.key);
    assert.equal(first.captionLines[0]?.text, "Welcome home");
    assert.equal(first.timeline[0]?.clip, 0);
    assert.ok((first.timeline[0]?.end ?? 0) > 2.9);
    assert.deepEqual(stages, ["clips", "watch", "cut", "style", "export", "check"]);
    const second = await render({
      ...order, ...first, revisions: [{ kind: "captions", note: "Correct greeting", paid: false, edits: [{ i: 0, text: "Welcome to the listing" }] }],
    }, AbortSignal.timeout(120_000), async () => {}, "second", io);
    assert.equal(plans, 1);
    assert.deepEqual(second.timeline, first.timeline);
    assert.equal(second.captionLines[0]?.text, "Welcome to the listing");
    assert.equal(second.version, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("re-voices the cut once and keeps its length and captions", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hub-reel-voice-"));
  try {
    const source = join(dir, "source.mp4");
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=360x640:rate=30",
      "-f", "lavfi", "-i", "sine=frequency=500:sample_rate=48000", "-t", "3", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", source]);
    const voiced = join(dir, "voiced.mp3");
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=1200:sample_rate=44100", "-t", "2.5", voiced]);
    const footage = await readFile(source);
    const outputs = new Map<string, Buffer>();
    const calls: string[] = [];
    const io: NonNullable<Parameters<typeof render>[4]> = {
      readObject: async () => new Response(new Uint8Array(footage)),
      downloadDriveClip: async () => { throw new Error("Unexpected Drive access."); },
      transcribe: async () => [{ text: "Welcome home", start: 0.15, end: 1 }],
      plan: testRenderIo.plan,
      changeVoice: async (_audio, voiceId) => { calls.push(voiceId); return readFile(voiced); },
      speak: async () => { throw new Error("Unexpected speech."); },
      putObject: async (key, body) => { outputs.set(key, body); },
    };
    const order: ReelOrder = {
      id: "voice", owner: "agent@example.com", agentName: "Test Agent", tier: "quick", price: 0, free: 1,
      status: "editing", clips: [{ id: "hub:fixture", name: "Fixture", keys: ["fixture"] }],
      options: { voice: "EXAVITQu4vr4xnSDxMaL", endCard: true, captions: true, lengthSec: 15, formats: ["instagram"] },
      payments: [], revisions: [], outputs: [], captionLines: [], legacyCostCredits: 0, deliveryNote: null,
      timeline: null, version: 0, generation: 1, notes: null, stage: null, statusNote: null, question: null,
      answer: null, queuedAt: null, pickedUpAt: null, createdAt: new Date(), updatedAt: new Date(),
    };
    const result = await render(order, AbortSignal.timeout(120_000), async () => {}, "voice", io);
    assert.deepEqual(calls, ["EXAVITQu4vr4xnSDxMaL"]);
    assert.equal(result.captionLines[0]?.text, "Welcome home");
    const out = join(dir, "out.mp4");
    await writeFile(out, outputs.get(result.outputs[0]!.key)!);
    const duration = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", out], { encoding: "utf8" }));
    assert.ok(Math.abs(duration - 5) < 0.3, `3s cut + 2s end card, got ${duration}`);
    // The 1200 Hz "new voice" replaced the 500 Hz original in the first second.
    const pcm = execFileSync("ffmpeg", ["-v", "error", "-ss", "0.5", "-t", "0.5", "-i", out, "-ac", "1", "-ar", "8000", "-f", "s16le", "-"]);
    let crossings = 0;
    for (let i = 2; i < pcm.length; i += 2) if ((pcm.readInt16LE(i - 2) < 0) !== (pcm.readInt16LE(i) < 0)) crossings++;
    assert.ok(crossings > 900, `expected ~1200 Hz audio, got ${crossings} zero crossings in 0.5s`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("picked effects render where placed, and an effects revision reuses the cut without planning", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hub-reel-picks-"));
  try {
    const source = join(dir, "source.mp4");
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=360x640:rate=30",
      "-f", "lavfi", "-i", "sine=frequency=500:sample_rate=48000", "-t", "4", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", source]);
    const footage = await readFile(source);
    let plans = 0;
    const io: NonNullable<Parameters<typeof render>[4]> = {
      readObject: async () => new Response(new Uint8Array(footage)),
      downloadDriveClip: async () => { throw new Error("Unexpected Drive access."); },
      transcribe: async () => [{ text: "Welcome home", start: 0.15, end: 1 }],
      plan: async (...args) => { plans++; return testRenderIo.plan(...args); },
      changeVoice: async () => { throw new Error("Unexpected voice change."); },
      speak: async () => { throw new Error("Unexpected speech."); },
      putObject: async () => {},
    };
    const order: ReelOrder = {
      id: "picks", owner: "agent@example.com", agentName: "Test Agent", tier: "quick", price: 0, free: 1,
      status: "editing", clips: [{ id: "hub:fixture", name: "Fixture", keys: ["fixture"] }],
      options: { captions: true, lengthSec: 15, formats: ["instagram"], effectPicks: [
        { kind: "graphic", template: "title-card", animation: "pop", fields: { title: "Welcome" }, placement: { at: "start" }, seconds: 1.5 },
        { kind: "sfx", sound: "pop", placement: { at: "start" } },
      ] },
      payments: [], revisions: [], outputs: [], captionLines: [], legacyCostCredits: 0, deliveryNote: null,
      timeline: null, effects: null, version: 0, generation: 1, notes: null, stage: null, statusNote: null, question: null,
      answer: null, queuedAt: null, pickedUpAt: null, createdAt: new Date(), updatedAt: new Date(),
    };
    const first = await render(order, AbortSignal.timeout(180_000), async () => {}, "first", io);
    assert.equal(plans, 1);
    assert.equal(first.effects.graphics[0]?.template, "title-card");
    assert.equal(first.effects.graphics[0]?.source, "pick");
    assert.equal(first.effects.sfx.length, 1);
    const edited = { ...first.effects, graphics: [], sfx: [{ clip: 0, at: 1, sound: "chime", source: "pick" as const }] };
    const second = await render({ ...order, ...first, revisions: [{ kind: "effects", note: "Effect changes", paid: false, effects: edited }] },
      AbortSignal.timeout(180_000), async () => {}, "second", io);
    assert.equal(plans, 1);
    assert.deepEqual(second.timeline, first.timeline);
    assert.deepEqual(second.effects, edited);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("one video with two scenes: the cut is split at the scene change and a 'between' transition lands there", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hub-reel-scenes-"));
  try {
    const source = join(dir, "source.mp4");
    // 3 s of test pattern, then 3 s of solid red: one hard scene change at 3 s inside a single file.
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "testsrc2=size=360x640:rate=30:duration=3", "-f", "lavfi", "-i", "color=c=red:size=360x640:rate=30:duration=3",
      "-f", "lavfi", "-i", "sine=frequency=500:sample_rate=48000:duration=6",
      "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v]", "-map", "[v]", "-map", "2:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", source]);
    const footage = await readFile(source);
    const io: NonNullable<Parameters<typeof render>[4]> = {
      readObject: async () => new Response(new Uint8Array(footage)),
      downloadDriveClip: async () => { throw new Error("Unexpected Drive access."); },
      transcribe: async () => [],
      plan: testRenderIo.plan,
      changeVoice: async () => { throw new Error("Unexpected voice change."); },
      speak: async () => { throw new Error("Unexpected speech."); },
      putObject: async () => {},
    };
    const order: ReelOrder = {
      id: "scenes", owner: "agent@example.com", agentName: "Test Agent", tier: "quick", price: 0, free: 1,
      status: "editing", clips: [{ id: "hub:fixture", name: "Fixture", keys: ["fixture"] }],
      options: { captions: false, lengthSec: 0, formats: ["instagram"], effectPicks: [
        { kind: "transition", style: "slideup", placement: { at: "between" } },
      ] },
      payments: [], revisions: [], outputs: [], captionLines: [], legacyCostCredits: 0, deliveryNote: null,
      timeline: null, effects: null, version: 0, generation: 1, notes: null, stage: null, statusNote: null, question: null,
      answer: null, queuedAt: null, pickedUpAt: null, createdAt: new Date(), updatedAt: new Date(),
    };
    const out = await render(order, AbortSignal.timeout(180_000), async () => {}, "scenes", io);
    assert.equal(out.timeline.length, 2, JSON.stringify(out.timeline));
    assert.ok(Math.abs(out.timeline[0]!.end - 3) < 0.2, JSON.stringify(out.timeline));
    assert.deepEqual(out.effects.transitions.map(t => [t.after, t.type]), [[0, "slideup"]]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
