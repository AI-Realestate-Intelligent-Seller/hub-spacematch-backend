import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { closeBrowser } from "../../src/modules/cma-builder/providers/browser/browser-pool.js";
import { TRANSITION_GROUPS } from "../../src/modules/reel-studio/reel-catalog.js";
import { joinGraph } from "../../src/modules/reel-studio/reel-effects.js";
import { render, testRenderIo } from "../../src/modules/reel-studio/reel-render.js";
import { isStudioTransition, renderStudioTransition, STUDIO_TRANSITIONS } from "../../src/modules/reel-studio/reel-studio-transitions.js";
import { type ReelOrder, TRANSITIONS } from "../../src/modules/reel-studio/reel.model.js";

after(() => closeBrowser());

test("every new transition is in the catalog and the renderer's list", () => {
  const names = TRANSITION_GROUPS.flatMap(g => g.items.map(i => i.type));
  for (const t of [...STUDIO_TRANSITIONS, "diagtl", "diagbr", "hlslice", "hrslice", "revealleft", "revealright", "revealup", "revealdown", "vdwind", "hrwind"]) {
    assert.ok((TRANSITIONS as readonly string[]).includes(t), `${t} in TRANSITIONS`);
    assert.ok(names.includes(t as never), `${t} in the catalog`);
  }
  assert.equal(new Set(names).size, names.length, "no duplicates");
});

test("a studio join plays part 1 up to the overlap, then the rendered clip, then part 2 after the overlap", () => {
  const { graph } = joinGraph([3, 3], [{ type: "heart", duration: 0.5 }], new Map([[0, 2]]));
  assert.match(graph, /trim=end=2\.500/);
  assert.match(graph, /\[2:v\]/);
  assert.match(graph, /trim=start=0\.500/);
  assert.match(graph, /concat=n=3:v=1:a=0/);
  assert.match(graph, /acrossfade=d=0\.5/);
  assert.doesNotMatch(graph, /xfade=transition=heart/);
});

test("renderStudioTransition mixes A into B frame by frame", async () => {
  const frame = (color: string) => execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `color=c=${color}:s=108x192`, "-frames:v", "1", "-f", "mjpeg", "-"]);
  const a = Array.from({ length: 6 }, () => frame("red")), b = Array.from({ length: 6 }, () => frame("blue"));
  const out = await renderStudioTransition("heart", a, b, { width: 108, height: 192 }, AbortSignal.timeout(60_000));
  assert.equal(out.length, 6);
  const avg = (jpeg: Buffer) => [...execFileSync("ffmpeg", ["-v", "error", "-i", "pipe:0", "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { input: jpeg })];
  const first = avg(out[0]!), last = avg(out.at(-1)!);
  assert.ok(first[0]! > 150 && first[2]! < 100, `starts red ${first}`);
  assert.ok(last[2]! > 150 && last[0]! < 100, `ends blue ${last}`);
  assert.ok(isStudioTransition("heart") && !isStudioTransition("fade"));
});

test("a studio transition renders between two scenes and keeps the xfade running time", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hub-reel-studio-"));
  try {
    const source = join(dir, "source.mp4");
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "testsrc2=size=360x640:rate=30:duration=3", "-f", "lavfi", "-i", "color=c=red:size=360x640:rate=30:duration=3",
      "-f", "lavfi", "-i", "sine=frequency=500:sample_rate=48000:duration=6",
      "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v]", "-map", "[v]", "-map", "2:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", source]);
    const footage = await readFile(source);
    const out = join(dir, "out.mp4");
    const io: NonNullable<Parameters<typeof render>[4]> = {
      readObject: async () => new Response(new Uint8Array(footage)),
      downloadDriveClip: async () => { throw new Error("Unexpected Drive access."); },
      transcribe: async () => [],
      plan: testRenderIo.plan,
      changeVoice: async () => { throw new Error("Unexpected voice change."); },
      speak: async () => { throw new Error("Unexpected speech."); },
      putObject: async (key, body) => { if (!key.includes("preview")) await writeFile(out, body); },
    };
    const order: ReelOrder = {
      id: "studio", owner: "agent@example.com", agentName: "Test Agent", tier: "quick", price: 0, free: 1,
      status: "editing", clips: [{ id: "hub:fixture", name: "Fixture", keys: ["fixture"] }],
      options: { captions: false, lengthSec: 0, formats: ["instagram"], effectPicks: [{ kind: "transition", style: "burn", duration: 0.6, placement: { at: "between" } }] },
      payments: [], revisions: [], outputs: [], captionLines: [], legacyCostCredits: 0, deliveryNote: null,
      timeline: null, effects: null, version: 0, generation: 1, notes: null, stage: null, statusNote: null, question: null,
      answer: null, queuedAt: null, pickedUpAt: null, createdAt: new Date(), updatedAt: new Date(),
    };
    const result = await render(order, AbortSignal.timeout(300_000), async () => {}, "studio", io);
    assert.deepEqual(result.effects.transitions.map(t => t.type), ["burn"]);
    const seconds = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", out]).toString());
    assert.ok(Math.abs(seconds - 5.4) < 0.25, `running time ${seconds}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("footage with a long still (tripod) shot renders: the still is the agent's footage, not a frozen render", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hub-reel-still-"));
  try {
    const source = join(dir, "source.mp4");
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "color=c=0x445566:size=360x640:rate=30:duration=5", "-f", "lavfi", "-i", "testsrc2=size=360x640:rate=30:duration=3",
      "-f", "lavfi", "-i", "sine=frequency=500:sample_rate=48000:duration=8",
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
      id: "still", owner: "agent@example.com", agentName: "Test Agent", tier: "quick", price: 0, free: 1,
      status: "editing", clips: [{ id: "hub:fixture", name: "Fixture", keys: ["fixture"] }],
      options: { captions: false, lengthSec: 0, formats: ["instagram"] },
      payments: [], revisions: [], outputs: [], captionLines: [], legacyCostCredits: 0, deliveryNote: null,
      timeline: null, effects: null, version: 0, generation: 1, notes: null, stage: null, statusNote: null, question: null,
      answer: null, queuedAt: null, pickedUpAt: null, createdAt: new Date(), updatedAt: new Date(),
    };
    const result = await render(order, AbortSignal.timeout(300_000), async () => {}, "still", io);
    assert.equal(result.outputs.length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
