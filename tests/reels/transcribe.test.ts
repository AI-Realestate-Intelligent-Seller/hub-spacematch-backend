// The Gemini backup for a Reel's transcript: pieces cut at the pauses, words on their times, used only when ElevenLabs fails.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
after(async () => (await import("../../src/integrations/cache/redis.js")).closeRedis());
import { transcribe } from "../../src/modules/reel-studio/reel-render.js";
import { geminiTranscribe, speechSpans, spreadWords } from "../../src/modules/reel-studio/reel-transcribe.js";

after(async () => (await import("../../src/integrations/cache/redis.js")).closeRedis());
const signal = new AbortController().signal;
// (a little room on purpose: a piece starts and ends just outside its sound, and MP3 smears it)
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) <= 0.12, `${a} is not near ${b}`);

/** Tones (speech) at these seconds over a quiet hiss. */
function sound(seconds: number, parts: [number, number][]) {
  const pcm = new Int16Array(seconds * 16_000);
  for (let i = 0; i < pcm.length; i++) {
    const t = i / 16_000;
    pcm[i] = Math.round((i * 7919 % 41) - 20 + (parts.some(([a, b]) => t >= a && t < b) ? 8000 * Math.sin(t * 1900) : 0));
  }
  return pcm;
}

test("sound is split at its pauses, and long stretches by length", () => {
  const spans = speechSpans(sound(6, [[0.5, 1.5], [2.5, 4]]));
  assert.equal(spans.length, 2);
  near(spans[0]!.start, 0.5); near(spans[0]!.end, 1.5); near(spans[1]!.start, 2.5); near(spans[1]!.end, 4);
  const long = speechSpans(sound(20, [[0, 20]]));
  assert.ok(long.length >= 4 && long.every(s => s.end - s.start <= 6.01));
  long.slice(1).forEach((s, i) => assert.equal(s.start, long[i]!.end)); // nothing is lost between them
  assert.deepEqual(speechSpans(new Int16Array(16_000)), []);
  assert.deepEqual(speechSpans(new Int16Array(0)), []);
});

test("words share their piece's time in order", () => {
  const words = spreadWords(" Welcome  home – Ann! ", { start: 1, end: 3 });
  assert.deepEqual(words.map(w => w.text), ["Welcome", "home", "Ann!"]);
  assert.equal(words[0]!.start, 1); near(words[2]!.end, 3);
  assert.ok(words[0]!.end - words[0]!.start > words[1]!.end - words[1]!.start && words[1]!.start === words[0]!.end);
  assert.deepEqual(spreadWords("", { start: 0, end: 1 }), []);
});

test("Gemini gets the pieces and its words get their times; a missing piece is an error", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hub-reel-words-"));
  try {
    const file = join(dir, "a.mp3");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=300:sample_rate=16000", "-t", "5", "-af", "volume=enable='between(t,2,3)':volume=0", file]);
    let asked: any;
    const words = await geminiTranscribe(file, signal, async req => { asked = req; return { pieces: [{ n: 1, text: "Hello there." }, { n: 2, text: "Bye." }] }; });
    assert.deepEqual(asked.audio.map((a: any) => [a.label, a.data.subarray(0, 4).toString()]), [["Piece 1", "RIFF"], ["Piece 2", "RIFF"]]);
    assert.deepEqual(words.map(w => w.text), ["Hello", "there.", "Bye."]);
    near(words[1]!.end, 2); near(words[2]!.start, 3);
    await assert.rejects(geminiTranscribe(file, signal, async () => ({ pieces: [{ n: 1, text: "Hello" }] })), /left out/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("the backup is used only when ElevenLabs fails", async () => {
  const word = (text: string) => async () => [{ text, start: 0, end: 1 }];
  const broke = async () => { throw new Error("quota_exceeded"); };
  assert.equal((await transcribe("x", signal, word("first"), word("backup")))[0]!.text, "first");
  assert.equal((await transcribe("x", signal, broke, word("backup")))[0]!.text, "backup");
  await assert.rejects(transcribe("x", signal, broke, null), /^Error: quota_exceeded$/);
  await assert.rejects(transcribe("x", signal, broke, async () => { throw new Error("no key"); }), /quota_exceeded.*Gemini backup failed too: no key/);
  const stopped = AbortSignal.abort();
  await assert.rejects(transcribe("x", stopped, broke, word("backup")), /quota_exceeded/); // a stopped job isn't started again
});
