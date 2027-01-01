// Google Gemini (generativelanguage API), called with fetch so no SDK is needed. Used by Voice Fill to turn the
// ElevenLabs transcript into the form's fields, by Reels as the backup transcript (reel-transcribe.ts), and by Kohda to edit or make images (generateImage). Key: GEMINI_API_KEY (Google AI Studio, https://aistudio.google.com/apikey).
import { config } from "../../config/index.js";

const API = "https://generativelanguage.googleapis.com/v1beta/models";

export class GeminiError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "GeminiError";
    this.status = status;
  }
}

export const geminiConfigured = () => !!config.gemini.apiKey;

type GeminiResponse = {
  candidates?: { content?: { parts?: { text?: string; inlineData?: { mimeType?: string; data?: string } }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  error?: { message?: string };
};

/** Gemini's "busy" answers (high demand, rate limit, server error): worth another try or another model. */
const BUSY = new Set([429, 500, 503, 504]);
const pause = (ms: number) => new Promise(r => setTimeout(r, ms));

type JsonRequest = {
  model: string; system: string; user: string; schema: object; signal?: AbortSignal;
  /** Sound to listen to, each after its label. */
  audio?: { label: string; mimeType: string; data: Buffer }[];
  /** How long one model may take (default 20 s). */
  timeoutMs?: number;
};

/**
 * One answer that must match `schema` (standard JSON Schema), as parsed JSON. Tries `model`, then each of
 * `fallbacks`; a busy model gets one quick retry before moving on. Other errors stop at once.
 */
export async function generateJson(req: JsonRequest & { fallbacks?: string[] }): Promise<Record<string, unknown>> {
  const models = [...new Set([req.model, ...(req.fallbacks ?? [])])];
  let last: unknown;
  for (const model of models) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        return await generateOnce({ ...req, model });
      } catch (e) {
        last = e;
        if (!(e instanceof GeminiError) || req.signal?.aborted) throw e;
        if (e.status === 404) break; // model retired or not offered to this key: try the next one
        if (!BUSY.has(e.status ?? 0)) throw e;
        if (attempt === 1) await pause(1200);
      }
    }
  }
  throw last;
}

async function generateOnce(req: JsonRequest): Promise<Record<string, unknown>> {
  const apiKey = config.gemini.apiKey;
  if (!apiKey) throw new GeminiError("The Gemini key isn't set (GEMINI_API_KEY).", 501);
  // A model that hasn't answered in time is treated as busy, so the next one is tried while the agent waits.
  const ms = req.timeoutMs ?? 20_000;
  const timeout = AbortSignal.timeout(ms);
  const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;
  let res: Response;
  try {
    res = await fetch(`${API}/${encodeURIComponent(req.model)}:generateContent`, {
    method: "POST",
    headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
    signal,
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: req.system }] },
      contents: [{ role: "user", parts: [{ text: req.user }, ...(req.audio ?? []).flatMap(a => [{ text: a.label }, { inlineData: { mimeType: a.mimeType, data: a.data.toString("base64") } }])] }],
      generationConfig: { responseMimeType: "application/json", responseJsonSchema: req.schema, temperature: 0 },
    }),
    });
  } catch (e) {
    if (timeout.aborted && !req.signal?.aborted) throw new GeminiError(`Gemini (${req.model}) didn't answer in ${ms / 1000} seconds.`, 504);
    throw new GeminiError(`Couldn't reach Gemini: ${e instanceof Error ? e.message : String(e)}`, 503);
  }
  const json = (await res.json().catch(() => ({}))) as GeminiResponse;
  if (!res.ok) throw new GeminiError(`Gemini request failed (HTTP ${res.status}): ${json.error?.message?.slice(0, 300) ?? ""}`, res.status);
  if (json.promptFeedback?.blockReason) throw new GeminiError(`Gemini blocked the request (${json.promptFeedback.blockReason}).`, 400);
  const c = json.candidates?.[0];
  const text = (c?.content?.parts ?? []).map(p => p.text ?? "").join("");
  if (!text || c?.finishReason === "MAX_TOKENS") throw new GeminiError(`Gemini returned no complete answer (${c?.finishReason ?? "empty"}).`, 502);
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new GeminiError("Gemini's answer wasn't valid JSON.", 502);
  }
}

/**
 * An image from Gemini's image models: `image` edited as `prompt` says, or a new one when there's no image.
 * Tries each model in turn (a retired one, 404, is skipped; a busy one gets one more try). Returns the picture and
 * any words the model added.
 */
export async function generateImage(req: { models: string[]; prompt: string; image?: { mimeType: string; data: Buffer }; signal?: AbortSignal }) {
  const apiKey = config.gemini.apiKey;
  if (!apiKey) throw new GeminiError("The Gemini key isn't set (GEMINI_API_KEY).", 501);
  if (!req.models.length) throw new GeminiError("No Gemini image model is set (GEMINI_IMAGE_MODELS).", 501);
  let last: unknown;
  for (const model of req.models) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        return await imageOnce(apiKey, model, req);
      } catch (e) {
        last = e;
        if (!(e instanceof GeminiError) || req.signal?.aborted) throw e;
        if (e.status === 404) break;
        if (!BUSY.has(e.status ?? 0)) throw e;
        if (attempt === 1) await pause(1500);
      }
    }
  }
  throw last;
}

async function imageOnce(apiKey: string, model: string, req: { prompt: string; image?: { mimeType: string; data: Buffer }; signal?: AbortSignal }) {
  const timeout = AbortSignal.timeout(90_000);
  const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;
  const parts = [
    ...(req.image ? [{ inlineData: { mimeType: req.image.mimeType, data: req.image.data.toString("base64") } }] : []),
    { text: req.prompt },
  ];
  let res: Response;
  try {
    res = await fetch(`${API}/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
      signal,
      body: JSON.stringify({ contents: [{ role: "user", parts }], generationConfig: { responseModalities: ["TEXT", "IMAGE"] } }),
    });
  } catch (e) {
    if (timeout.aborted && !req.signal?.aborted) throw new GeminiError(`Gemini (${model}) didn't finish the image in 90 seconds.`, 504);
    throw new GeminiError(`Couldn't reach Gemini: ${e instanceof Error ? e.message : String(e)}`, 503);
  }
  const json = (await res.json().catch(() => ({}))) as GeminiResponse;
  // Out of quota (e.g. a free-tier key: image models have none there) isn't "busy": no retry, no other model.
  if (res.status === 429 && /quota/i.test(json.error?.message ?? "")) {
    throw new GeminiError(`Gemini has no image quota left on this key (${model}): ${json.error?.message?.slice(0, 200) ?? ""}`, 402);
  }
  if (!res.ok) throw new GeminiError(`Gemini request failed (HTTP ${res.status}): ${json.error?.message?.slice(0, 300) ?? ""}`, res.status);
  if (json.promptFeedback?.blockReason) throw new GeminiError(`Gemini refused this image (${json.promptFeedback.blockReason}).`, 400);
  const c = json.candidates?.[0];
  const picture = (c?.content?.parts ?? []).find(p => p.inlineData?.data);
  const text = (c?.content?.parts ?? []).map(p => p.text ?? "").join("").trim();
  if (!picture?.inlineData?.data) {
    throw new GeminiError(text ? `Gemini didn't make an image: ${text.slice(0, 300)}` : `Gemini returned no image (${c?.finishReason ?? "empty"}).`, 422);
  }
  return { mimeType: picture.inlineData.mimeType ?? "image/png", data: Buffer.from(picture.inlineData.data, "base64"), text, model };
}
