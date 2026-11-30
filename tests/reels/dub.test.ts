import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ReelOrder } from "../../src/modules/reel-studio/reel.model.js";
import { dubSentences, render, testRenderIo } from "../../src/modules/reel-studio/reel-render.js";

test("captions merge into sentences at punctuation and pauses", () => {
  const s = dubSentences([
    { i: 0, start: 0, end: 1, text: "Are you looking" }, { i: 1, start: 1.1, end: 2, text: "for an easy way?" },
    { i: 2, start: 2.2, end: 3, text: "My name is" }, { i: 3, start: 4.5, end: 5, text: "Mike." },
  ]);
  assert.deepEqual(s.map(x => x.text), ["Are you looking for an easy way?", "My name is", "Mike."]);
  assert.deepEqual([s[0]!.start, s[0]!.end], [0, 2]);
});

test("a Fish 'My voice' order dubs each sentence from the captions and keeps the cut's length", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hub-reel-dub-"));
  try {
    const source = join(dir, "source.mp4");
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=360x640:rate=30",
      "-f", "lavfi", "-i", "sine=frequency=300:sample_rate=48000", "-t", "6", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", source]);
    const footage = await readFile(source);
    const outputs = new Map<string, Buffer>();
    const spoken: { text: string; voice: string }[] = [];
    const io: NonNullable<Parameters<typeof render>[4]> = {
      readObject: async () => new Response(new Uint8Array(footage)),
      downloadDriveClip: async () => { throw new Error("Unexpected Drive access."); },
      transcribe: async () => [
        { text: "Welcome", start: 0.2, end: 0.7 }, { text: "home.", start: 0.75, end: 1.2 },
        { text: "Three", start: 2.5, end: 2.9 }, { text: "bedrooms.", start: 2.95, end: 3.6 },
      ],
      plan: testRenderIo.plan,
      changeVoice: async () => { throw new Error("Fish voices must dub, not re-voice."); },
      speak: async (text, voice) => {
        spoken.push({ text, voice });
        const f = join(dir, `tts-${spoken.length}.mp3`); // a 1200 Hz tone stands in for the cloned voice
        execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=1200:sample_rate=44100", "-t", "0.9", f]);
        return readFile(f);
      },
      putObject: async (key, body) => { outputs.set(key, body); },
    };
    const order = {
      id: "dub", owner: "agent@example.com", agentName: "Test Agent", tier: "quick", price: 0, free: 1, status: "editing",
      clips: [{ id: "hub:fixture", name: "Fixture", keys: ["fixture"] }],
      options: { voice: "fish:abc123def456", captions: true, lengthSec: 15, formats: ["instagram"] },
      payments: [], revisions: [], outputs: [], captionLines: [], legacyCostCredits: 0, deliveryNote: null, timeline: null, effects: null,
      version: 0, generation: 1, notes: null, stage: null, statusNote: null, question: null, answer: null,
      queuedAt: null, pickedUpAt: null, createdAt: new Date(), updatedAt: new Date(),
    } as unknown as ReelOrder;
    const result = await render(order, AbortSignal.timeout(120_000), async () => {}, "dub", io);
    assert.deepEqual(spoken, [{ text: "Welcome home.", voice: "abc123def456" }, { text: "Three bedrooms.", voice: "abc123def456" }]);
    assert.deepEqual(result.notes, []);
    const out = join(dir, "out.mp4");
    await writeFile(out, outputs.get(result.outputs[0]!.key)!);
    const duration = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", out], { encoding: "utf8" }));
    assert.ok(Math.abs(duration - 6) < 0.25, `cut length kept, got ${duration}`);
    // At 2.8 s the dubbed "Three bedrooms." (1200 Hz) is playing, not the original 300 Hz audio.
    const pcm = execFileSync("ffmpeg", ["-v", "error", "-ss", "2.7", "-t", "0.4", "-i", out, "-ac", "1", "-ar", "8000", "-f", "s16le", "-"]);
    let crossings = 0;
    for (let i = 2; i < pcm.length; i += 2) if ((pcm.readInt16LE(i - 2) < 0) !== (pcm.readInt16LE(i) < 0)) crossings++;
    assert.ok(crossings > 700, `expected the dubbed voice, got ${crossings} zero crossings in 0.4 s`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
