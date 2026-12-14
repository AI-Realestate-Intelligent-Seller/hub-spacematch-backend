// Kohda's image editing (npm run test:connectors): Gemini's image answer read back; a retired model is skipped.
import assert from "node:assert/strict";
import { test } from "node:test";
import { config } from "../../src/config/index.js";
import { GeminiError, generateImage } from "../../src/integrations/gemini/gemini.client.js";

test("Gemini images: retired model skipped, image and words read back, refusals named", async () => {
  const realFetch = globalThis.fetch;
  const key = config.gemini.apiKey;
  (config.gemini as { apiKey?: string }).apiKey = "test-key";
  const asked: { model: string; body: { contents: { parts: Record<string, unknown>[] }[]; generationConfig: unknown } }[] = [];
  const answers: [number, unknown][] = [
    [404, { error: { message: "model not found" } }],
    [200, { candidates: [{ content: { parts: [{ text: "Here you go." }, { inlineData: { mimeType: "image/png", data: Buffer.from("PNGDATA").toString("base64") } }] } }] }],
    [200, { candidates: [{ content: { parts: [{ text: "I can't edit photos of real people." }] }, finishReason: "STOP" }] }],
    [429, { error: { message: "You exceeded your current quota, please check your plan and billing details." } }],
  ];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    asked.push({ model: decodeURIComponent(String(url).split("/models/")[1]!.split(":")[0]!), body: JSON.parse(String(init.body)) });
    const [status, json] = answers.shift()!;
    return new Response(JSON.stringify(json), { status });
  }) as typeof fetch;
  try {
    const out = await generateImage({ models: ["old-model", "new-model"], prompt: "Make the ball red.", image: { mimeType: "image/jpeg", data: Buffer.from("JPEG") } });
    assert.deepEqual([out.model, out.mimeType, out.data.toString(), out.text], ["new-model", "image/png", "PNGDATA", "Here you go."]);
    assert.deepEqual(asked.map(a => a.model), ["old-model", "new-model"]);
    assert.deepEqual(asked[1]!.body.contents[0]!.parts, [{ inlineData: { mimeType: "image/jpeg", data: Buffer.from("JPEG").toString("base64") } }, { text: "Make the ball red." }]);
    assert.deepEqual(asked[1]!.body.generationConfig, { responseModalities: ["TEXT", "IMAGE"] });
    await assert.rejects(generateImage({ models: ["new-model"], prompt: "Swap the face." }), (e: unknown) =>
      e instanceof GeminiError && e.status === 422 && /real people/.test(e.message));
    await assert.rejects(generateImage({ models: ["new-model", "other-model"], prompt: "A house." }), (e: unknown) =>
      e instanceof GeminiError && e.status === 402);
    assert.equal(asked.length, 4); // out of quota: no retry, no second model
  } finally {
    globalThis.fetch = realFetch;
    (config.gemini as { apiKey?: string }).apiKey = key;
  }
});

test("OpenAI images first, Gemini as backup: edits sent as a file, refusals stop, no quota falls back", async () => {
  const { openaiImage } = await import("../../src/integrations/openai/images.js");
  const { produce } = await import("../../src/modules/assistant/assistant.images.js");
  const realFetch = globalThis.fetch;
  const saved = { openai: config.openai.apiKey, gemini: config.gemini.apiKey, providers: config.images.providers };
  Object.assign(config.openai, { apiKey: "sk-test" });
  Object.assign(config.gemini, { apiKey: "g-test" });
  Object.assign(config.images, { providers: ["openai", "gemini"] });
  const calls: { url: string; init: RequestInit }[] = [];
  let answers: [number, unknown][] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init });
    const [status, json] = answers.shift()!;
    return new Response(JSON.stringify(json), { status });
  }) as typeof fetch;
  const png = { data: [{ b64_json: Buffer.from("OPENAIPNG").toString("base64") }], output_format: "png" };
  try {
    // An edit: multipart with the image; a missing model is skipped.
    answers = [[404, { error: { code: "model_not_found", message: "The model does not exist" } }], [200, png]];
    const out = await openaiImage({ models: ["gpt-old", "gpt-image-2"], quality: "medium", prompt: "Make the ball red.", image: { mimeType: "image/jpeg", data: Buffer.from("JPEG") } });
    assert.deepEqual([out.model, out.mimeType, out.data.toString()], ["gpt-image-2", "image/png", "OPENAIPNG"]);
    assert.match(calls[1]!.url, /\/images\/edits$/);
    const form = calls[1]!.init.body as FormData;
    assert.deepEqual([form.get("model"), form.get("prompt"), form.get("quality"), (form.get("image") as File).type], ["gpt-image-2", "Make the ball red.", "medium", "image/jpeg"]);

    // A new image: JSON to /generations.
    calls.length = 0;
    answers = [[200, png]];
    await openaiImage({ models: ["gpt-image-2"], quality: "low", prompt: "A modern kitchen." });
    assert.match(calls[0]!.url, /\/images\/generations$/);
    assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), { model: "gpt-image-2", prompt: "A modern kitchen.", quality: "low" });

    // OpenAI out of quota → Gemini makes it.
    calls.length = 0;
    answers = [
      [429, { error: { code: "insufficient_quota", message: "You exceeded your current quota." } }],
      [200, { candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: Buffer.from("GEMINIPNG").toString("base64") } }] } }] }],
    ];
    const backup = await produce("Make the ball red.", { mimeType: "image/png", data: Buffer.from("PNG") });
    assert.equal(backup.data.toString(), "GEMINIPNG");
    assert.deepEqual(calls.map(c => new URL(c.url).host), ["api.openai.com", "generativelanguage.googleapis.com"]);

    // A refusal stops: not sent to Gemini.
    calls.length = 0;
    answers = [[400, { error: { code: "moderation_blocked", message: "Your request was rejected by the safety system." } }]];
    await assert.rejects(produce("Put a celebrity in it."), (e: unknown) => (e as { status?: number }).status === 422);
    assert.equal(calls.length, 1);

    // HEIC: OpenAI can't edit it, so Gemini does.
    calls.length = 0;
    answers = [[200, { candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: "QQ==" } }] } }] }]];
    await produce("Brighter.", { mimeType: "image/heic", data: Buffer.from("HEIC") });
    assert.deepEqual(calls.map(c => new URL(c.url).host), ["generativelanguage.googleapis.com"]);
  } finally {
    globalThis.fetch = realFetch;
    Object.assign(config.openai, { apiKey: saved.openai });
    Object.assign(config.gemini, { apiKey: saved.gemini });
    Object.assign(config.images, { providers: saved.providers });
  }
});
