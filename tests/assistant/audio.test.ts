// npm run test:assistant-audio — Kohda's audio (POST /assistant/audio) and sandbox files: input checks and ElevenLabs answers.
import assert from "node:assert/strict";
import { test } from "node:test";
import { audioBody, makeAudio, musicError, musicPrompt, sandboxFileBody } from "../../src/modules/assistant/assistant.audio.js";
import { config } from "../../src/config/index.js";

test("speak needs words; sing needs a style too; lengths are capped", () => {
  assert.ok(audioBody.safeParse({ mode: "speak", text: "Hello there" }).success);
  assert.equal(audioBody.safeParse({ mode: "speak", text: "x".repeat(2501) }).success, false);
  assert.equal(audioBody.safeParse({ mode: "sing", text: "La la la" }).success, false);
  assert.ok(audioBody.safeParse({ mode: "sing", text: "La la la", style: "upbeat Punjabi pop", seconds: 45 }).success);
  assert.equal(audioBody.safeParse({ mode: "sing", text: "La", style: "pop", seconds: 600 }).success, false);
  assert.equal(audioBody.safeParse({ mode: "sing", text: "La", style: "pop", extra: 1 }).success, false);
});

test("the music prompt is the style, then the lyrics word for word", () => {
  assert.equal(musicPrompt(" line one\nline two ", " soft acoustic "), "soft acoustic\n\nSing these lyrics exactly:\nline one\nline two");
});

test("without the Music key, singing answers 501 and nothing is made", async () => {
  const saved = config.assistant.musicKey;
  (config.assistant as { musicKey?: string }).musicKey = undefined;
  try {
    await assert.rejects(makeAudio({ id: "u1" } as never, { mode: "sing", text: "La", style: "pop" }), (e: { status?: number; code?: string }) =>
      e.status === 501 && e.code === "music_not_set_up");
  } finally {
    (config.assistant as { musicKey?: string }).musicKey = saved;
  }
});

test("ElevenLabs refusals become plain answers, with its suggestion when given", () => {
  const bad = musicError(400, JSON.stringify({ detail: { status: "bad_prompt", message: "copyrighted lyrics", data: { prompt_suggestion: "An original Punjabi pop song" } } }));
  assert.equal(bad.status, 422);
  assert.match(bad.message, /original Punjabi pop song/);
  assert.equal(musicError(401, "").status, 502);
  assert.match(musicError(402, "quota exceeded").message, /credit/);
  assert.equal(musicError(422, JSON.stringify({ detail: [{ msg: "bad length" }] })).status, 400);
});

test("sandbox files: a name, a MIME type and base64 data", () => {
  assert.ok(sandboxFileBody.safeParse({ name: "chart.png", mimeType: "image/png", data: "aGk=" }).success);
  assert.equal(sandboxFileBody.safeParse({ name: "x", mimeType: "not a type", data: "aGk=" }).success, false);
});
