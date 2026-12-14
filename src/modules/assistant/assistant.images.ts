// Images in the Kohda chat.
//   imageContent: an image the person attached (or Kohda made for them), for the chat to show and for Kohda to look at.
//   makeImage: edit an attached image, or make a new one: OpenAI first, Gemini as the backup (IMAGE_PROVIDERS). The
//              backup is used only when a provider can't (no key, no quota, model missing, down), never to get around a
//              refusal. The result is saved as a new chat upload of theirs ("up:<id>"), so any feature taking an upload can use it.
// Uploads are per person (assistant.uploads.ts): nobody can read or edit someone else's.
import { z } from "zod";
import { config } from "../../config/index.js";
import { GeminiError, generateImage, geminiConfigured } from "../../integrations/gemini/gemini.client.js";
import { OPENAI_EDITABLE, OpenAIImageError, openaiImage } from "../../integrations/openai/images.js";
import type { AuthUser } from "../../types/auth.js";
import { HttpError, serviceUnavailable } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import { readUpload, saveUpload, uploadRef } from "./assistant.uploads.js";

/** What Gemini takes in (inline, 20 MB per request). */
const EDITABLE = /^image\/(jpeg|png|webp|heic|heif)$/;
const MAX_EDIT_BYTES = 15 * 1024 ** 2;
/** What the chat shows and Kohda looks at. */
const VIEWABLE = /^image\/(?!svg)/; // not SVG: it can carry scripts
const MAX_VIEW_BYTES = 30 * 1024 ** 2;

export const imageBody = z.object({
  prompt: z.string().trim().min(3, "Say what the image should look like.").max(2000),
  /** The attached image to edit; without it a new image is made. */
  upload: uploadRef.optional(),
  /** File name for the result, without the extension. */
  name: z.string().trim().min(1).max(100).optional(),
}).strict();

export async function imageContent(actor: Pick<AuthUser, "id">, id: string) {
  const { body, upload } = await readUpload(actor, `up:${id}`, { maxBytes: MAX_VIEW_BYTES, types: VIEWABLE, what: "image" });
  return { body, mimeType: upload.mimeType, name: upload.name };
}

const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
const fileBase = (name: string) => name.replace(/\.[^.]+$/, "").replace(/[^\w .-]+/g, "").trim().slice(0, 90) || "image";

type Made = { mimeType: string; data: Buffer; text: string; model: string };
type Provider = { name: "openai" | "gemini"; ready: () => boolean; takes: (mimeType: string) => boolean; make: (prompt: string, image?: { mimeType: string; data: Buffer }) => Promise<Made> };

const PROVIDERS: Record<"openai" | "gemini", Provider> = {
  openai: {
    name: "openai",
    ready: () => Boolean(config.openai.apiKey) && config.openai.imageModels.length > 0,
    takes: mimeType => OPENAI_EDITABLE.test(mimeType),
    make: (prompt, image) => openaiImage({ models: config.openai.imageModels, quality: config.openai.imageQuality, prompt, image }),
  },
  gemini: {
    name: "gemini",
    ready: () => geminiConfigured() && config.gemini.imageModels.length > 0,
    takes: mimeType => EDITABLE.test(mimeType),
    make: (prompt, image) => generateImage({ models: config.gemini.imageModels, prompt, image }),
  },
};

const refused = (e: unknown) =>
  (e instanceof OpenAIImageError && e.kind === "refused") || (e instanceof GeminiError && (e.status === 400 || e.status === 422));

/** POST /assistant/images: the new image, saved as the person's upload. */
export async function makeImage(actor: AuthUser, input: z.infer<typeof imageBody>) {
  if (!readyProviders().length) throw serviceUnavailable("Image editing isn't set up (an OpenAI or Gemini key, IMAGE_PROVIDERS).");
  const source = input.upload ? await readUpload(actor, input.upload, { maxBytes: MAX_EDIT_BYTES, types: EDITABLE, what: "photo to edit" }) : null;
  const out = await produce(input.prompt, source ? { mimeType: source.upload.mimeType, data: source.body } : undefined);
  const base = input.name ? fileBase(input.name) : source ? `${fileBase(source.upload.name)}-edited` : "image";
  const name = `${base}.${EXT[out.mimeType] ?? "png"}`;
  const saved = await saveUpload(actor, { name, mimeType: out.mimeType }, new Blob([new Uint8Array(out.data)]).stream());
  logger.info("image editing: made", { model: out.model, edited: Boolean(source) });
  return { ...saved, image: true, ...(out.text ? { note: out.text.slice(0, 500) } : {}) };
}

const readyProviders = () => config.images.providers.map(name => PROVIDERS[name]).filter(p => p.ready());

/** The image from the first provider that can make it; the next one only when a provider can't (never after a refusal). */
export async function produce(prompt: string, image?: { mimeType: string; data: Buffer }): Promise<Made> {
  const able = readyProviders().filter(p => !image || p.takes(image.mimeType));
  if (!able.length) throw new HttpError(422, "image_type", "That kind of image can't be edited here. Attach a JPEG, PNG or WebP.");

  let out: Made | null = null;
  const failures: string[] = [];
  for (const provider of able) {
    try {
      out = await provider.make(prompt, image);
      break;
    } catch (e) {
      if (refused(e)) throw new HttpError(422, "image_refused", (e as Error).message);
      if (!(e instanceof OpenAIImageError || e instanceof GeminiError)) throw e;
      failures.push(`${provider.name}: ${e.message}`);
      logger.warn("image editing: provider failed, trying the backup", { provider: provider.name, error: e.message.slice(0, 300) });
    }
  }
  if (!out) {
    const quota = failures.every(f => /quota|billing/i.test(f));
    throw new HttpError(quota ? 503 : 502, quota ? "image_quota" : "image_failed",
      quota ? "Image editing isn't available right now: the image services have no quota left on the Hub's keys. An admin needs to check billing (OpenAI and Google)."
        : `Image editing didn't work just now. ${failures.join(" ").slice(0, 600)}`);
  }
  return out;
}
