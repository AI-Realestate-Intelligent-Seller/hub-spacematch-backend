import { recordUsage } from "../../modules/api-keys/usage.service.js";
// OpenAI Images API (https://platform.openai.com/docs/api-reference/images), called with fetch so no SDK is needed.
// Used by Kohda's image editing (assistant.images.ts): edit an image (/images/edits) or make one (/images/generations).
import { config } from "../../config/index.js";

const API = "https://api.openai.com/v1/images";

/** refused: OpenAI won't make this (the person's to know). unavailable: this key or model can't now (try the backup). */
export class OpenAIImageError extends Error {
  readonly kind: "refused" | "unavailable";
  readonly status?: number;
  constructor(message: string, kind: "refused" | "unavailable", status?: number) {
    super(message);
    this.name = "OpenAIImageError";
    this.kind = kind;
    this.status = status;
  }
}

/** What /images/edits takes. */
export const OPENAI_EDITABLE = /^image\/(png|jpeg|webp)$/;
const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

type ImagesResponse = { usage?: unknown; data?: { b64_json?: string; revised_prompt?: string }[]; output_format?: string; error?: { message?: string; code?: string; type?: string } };

/**
 * `image` edited as `prompt` says, or a new image without one. Tries each model in turn: a missing one is skipped, a
 * busy one gets one more try. Refusals stop at once.
 */
export async function openaiImage(req: { models: string[]; quality: string; prompt: string; image?: { mimeType: string; data: Buffer }; signal?: AbortSignal }) {
  const apiKey = config.openai.apiKey;
  if (!apiKey) throw new OpenAIImageError("No OpenAI key is set (OPENAI_KEY).", "unavailable");
  if (req.image && !OPENAI_EDITABLE.test(req.image.mimeType)) throw new OpenAIImageError(`OpenAI can't edit ${req.image.mimeType} images.`, "unavailable");
  let last: unknown = new OpenAIImageError("No OpenAI image model is set (OPENAI_IMAGE_MODELS).", "unavailable");
  for (const model of req.models) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        return await once(apiKey, model, req);
      } catch (e) {
        last = e;
        if (!(e instanceof OpenAIImageError) || e.kind === "refused" || req.signal?.aborted) throw e;
        if (e.status === 404) break; // this model isn't offered to the key: the next one
        if (!(e.status === 429 || (e.status ?? 0) >= 500) || /quota|billing/i.test(e.message)) throw e;
        if (attempt === 1) await new Promise(r => setTimeout(r, 1500));
      }
    }
  }
  throw last;
}

async function once(apiKey: string, model: string, req: { quality: string; prompt: string; image?: { mimeType: string; data: Buffer }; signal?: AbortSignal }) {
  const timeout = AbortSignal.timeout(150_000); // high-detail images can take a minute or two
  const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;
  let res: Response;
  try {
    if (req.image) {
      const form = new FormData();
      form.set("model", model);
      form.set("prompt", req.prompt);
      form.set("quality", req.quality);
      form.set("image", new Blob([new Uint8Array(req.image.data)], { type: req.image.mimeType }), `image.${EXT[req.image.mimeType] ?? "png"}`);
      res = await fetch(`${API}/edits`, { method: "POST", headers: { Authorization: `Bearer ${apiKey}` }, body: form, signal });
    } else {
      res = await fetch(`${API}/generations`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model, prompt: req.prompt, quality: req.quality }),
        signal,
      });
    }
  } catch (e) {
    if (timeout.aborted && !req.signal?.aborted) throw new OpenAIImageError(`OpenAI (${model}) didn't finish the image in time.`, "unavailable", 504);
    throw new OpenAIImageError(`Couldn't reach OpenAI: ${e instanceof Error ? e.message : String(e)}`, "unavailable", 503);
  }
  const json = (await res.json().catch(() => ({}))) as ImagesResponse;
  if (!res.ok) {
    const message = json.error?.message?.slice(0, 300) ?? "";
    const code = json.error?.code ?? "";
    // Safety refusals: say so, and don't send the same request elsewhere.
    if (res.status === 400 && /moderation|safety|content_policy/i.test(`${code} ${message}`)) {
      throw new OpenAIImageError(`OpenAI won't make this image: ${message}`, "refused", 400);
    }
    const status = code === "model_not_found" ? 404 : res.status;
    throw new OpenAIImageError(`OpenAI image request failed (${model}, HTTP ${res.status}${code ? `, ${code}` : ""}): ${message}`, "unavailable", status);
  }
  await recordUsage("openai", model, json.usage);
  const b64 = json.data?.[0]?.b64_json;
  if (!b64) throw new OpenAIImageError(`OpenAI (${model}) returned no image.`, "unavailable", 502);
  const format = json.output_format ?? "png";
  return { mimeType: `image/${format === "jpg" ? "jpeg" : format}`, data: Buffer.from(b64, "base64"), text: "", model };
}
