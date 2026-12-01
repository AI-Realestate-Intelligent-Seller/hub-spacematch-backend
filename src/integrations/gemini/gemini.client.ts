// Google Gemini (generativelanguage API), called with fetch so no SDK is needed. Used by Voice Fill to turn the
// ElevenLabs transcript into the form's fields. Key: GEMINI_API_KEY (Google AI Studio, https://aistudio.google.com/apikey).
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
  candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  error?: { message?: string };
};

/** Gemini's "busy" answers (high demand, rate limit, server error): worth another try or another model. */
const BUSY = new Set([429, 500, 503, 504]);
const pause = (ms: number) => new Promise(r => setTimeout(r, ms));

/**
 * One answer that must match `schema` (standard JSON Schema), as parsed JSON. Tries `model`, then each of
 * `fallbacks`; a busy model gets one quick retry before moving on. Other errors stop at once.
 */
export async function generateJson(req: { model: string; fallbacks?: string[]; system: string; user: string; schema: object; signal?: AbortSignal }): Promise<Record<string, unknown>> {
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

async function generateOnce(req: { model: string; system: string; user: string; schema: object; signal?: AbortSignal }): Promise<Record<string, unknown>> {
  const apiKey = config.gemini.apiKey;
  if (!apiKey) throw new GeminiError("The Gemini key isn't set (GEMINI_API_KEY).", 501);
  // A model that hasn't answered in 20 s is treated as busy, so the next one is tried while the agent waits.
  const timeout = AbortSignal.timeout(20_000);
  const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;
  let res: Response;
  try {
    res = await fetch(`${API}/${encodeURIComponent(req.model)}:generateContent`, {
    method: "POST",
    headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
    signal,
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: req.system }] },
      contents: [{ role: "user", parts: [{ text: req.user }] }],
      generationConfig: { responseMimeType: "application/json", responseJsonSchema: req.schema, temperature: 0 },
    }),
    });
  } catch (e) {
    if (timeout.aborted && !req.signal?.aborted) throw new GeminiError(`Gemini (${req.model}) didn't answer in 20 seconds.`, 504);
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
