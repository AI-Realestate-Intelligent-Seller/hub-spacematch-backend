// Files attached in the Kohda chat (the paperclip). Any kind of file: the browser uploads it straight to storage in
// 16 MB parts, and the question carries only its id ("up:<id>"). The feature that uses it then takes the id instead
// of the bytes (headshot, roster photo, feedback screenshot, CMA attachment or CSV, Reel clip or music, My voice,
// My videos on Drive), so Kohda never handles file contents.
//
//   chat-uploads/<userId>/<id>/meta.json   { name, size, mimeType, parts, ready }
//   chat-uploads/<userId>/<id>/<part>      the bytes
//
// The user id in the key is the ownership check: one person can never use another's upload.
import { z } from "zod";
import { config } from "../../config/index.js";
import { objectSize, objectStream, putObject, readReportObject, signedUploadUrl } from "../../integrations/storage/storage.client.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, conflict, notFound, serviceUnavailable } from "../../utils/http-error.js";
import { newId } from "../../utils/id.js";

/** Part size: the same as Reel Studio's, so a Reel clip can be copied part for part. */
export const UPLOAD_CHUNK = 16 * 1024 ** 2;
const MAX_BYTES = 5 * 1024 ** 3;

export const uploadBody = z.object({
  name: z.string().trim().min(1).max(180),
  size: z.number().int().min(1, "The file is empty.").max(MAX_BYTES, "Files can be up to 5 GB."),
  mimeType: z.string().trim().toLowerCase().regex(/^[\w.+-]+\/[\w.+-]+$/, "Unknown file type.").max(100),
});
const idSchema = z.string().regex(/^[\w-]{10,40}$/, "Unknown upload.");
/** What a feature accepts in place of the file itself: { "upload": "up:<id>" }. */
export const uploadRef = z.string().regex(/^up:[\w-]{10,40}$/, "Attach the file in the chat first.");
export const fromUpload = z.object({ upload: uploadRef }).strict();

export type ChatUpload = { id: string; name: string; size: number; mimeType: string; parts: number; keys: string[] };
type Meta = { name: string; size: number; mimeType: string; parts: number; ready: boolean };

const base = (userId: string, id: string) => `chat-uploads/${userId}/${id}`;
const metaKey = (userId: string, id: string) => `${base(userId, id)}/meta.json`;
const partKey = (userId: string, id: string, part: number) => `${base(userId, id)}/${part}`;

function needStorage() {
  if (!config.storage.isConfigured) throw serviceUnavailable("File storage is not configured.");
}

async function readMeta(userId: string, id: string): Promise<Meta | null> {
  const raw = await readReportObject(metaKey(userId, id));
  return raw ? (JSON.parse(raw.toString("utf8")) as Meta) : null;
}

/** POST /assistant/uploads: where the browser PUTs each part. */
export async function beginUpload(actor: AuthUser, input: z.infer<typeof uploadBody>) {
  needStorage();
  const id = newId();
  const parts = Math.ceil(input.size / UPLOAD_CHUNK);
  const urls = await Promise.all(Array.from({ length: parts }, (_, part) => signedUploadUrl(partKey(actor.id, id, part), "application/octet-stream", 3600)));
  const meta: Meta = { name: input.name, size: input.size, mimeType: input.mimeType, parts, ready: false };
  await putObject(metaKey(actor.id, id), Buffer.from(JSON.stringify(meta)), "application/json");
  return { id, urls, chunkSize: UPLOAD_CHUNK };
}

/** POST /assistant/uploads/:id/complete: checks every part arrived whole. */
export async function finishUpload(actor: AuthUser, rawId: string) {
  needStorage();
  const id = idSchema.parse(rawId);
  const meta = await readMeta(actor.id, id);
  if (!meta) throw notFound("Upload not found.");
  if (!meta.ready) {
    for (let start = 0; start < meta.parts; start += 24) {
      const parts = Array.from({ length: Math.min(24, meta.parts - start) }, (_, i) => start + i);
      const sizes = await Promise.all(parts.map(part => objectSize(partKey(actor.id, id, part))));
      if (sizes.some((size, i) => size !== Math.min(UPLOAD_CHUNK, meta.size - parts[i]! * UPLOAD_CHUNK))) {
        throw conflict("Some parts of the file are missing. Attach it again.");
      }
    }
    await putObject(metaKey(actor.id, id), Buffer.from(JSON.stringify({ ...meta, ready: true })), "application/json");
  }
  return { id: `up:${id}`, name: meta.name, size: meta.size, mimeType: meta.mimeType };
}

/**
 * A file the server fetched for the person (from their Google Drive), saved as a finished chat upload: the stream is
 * cut into the same 16 MB parts the browser would send. Returns what the chat shows and sends with the question.
 */
export async function saveUpload(actor: Pick<AuthUser, "id">, file: { name: string; mimeType: string }, body: ReadableStream<Uint8Array>, maxBytes = MAX_BYTES) {
  needStorage();
  const id = newId();
  const reader = body.getReader();
  let part = 0;
  let size = 0;
  let held: Uint8Array[] = [];
  let heldBytes = 0;
  const flush = async () => {
    if (!heldBytes) return;
    await putObject(partKey(actor.id, id, part++), Buffer.concat(held), "application/octet-stream");
    held = [];
    heldBytes = 0;
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw badRequest(`“${file.name}” is too big to bring into the chat (${Math.round(maxBytes / 1024 ** 3 * 10) / 10} GB max).`);
    }
    let rest = value;
    while (rest.byteLength) {
      const take = Math.min(UPLOAD_CHUNK - heldBytes, rest.byteLength);
      held.push(rest.subarray(0, take));
      heldBytes += take;
      rest = rest.subarray(take);
      if (heldBytes === UPLOAD_CHUNK) await flush();
    }
  }
  await flush();
  if (!size) throw badRequest(`“${file.name}” is empty.`);
  const meta: Meta = { name: file.name.slice(0, 180), size, mimeType: file.mimeType, parts: part, ready: true };
  await putObject(metaKey(actor.id, id), Buffer.from(JSON.stringify(meta)), "application/json");
  return { id: `up:${id}`, name: meta.name, size, mimeType: meta.mimeType };
}

/** A finished upload of this person's, by its "up:<id>". */
export async function chatUpload(actor: Pick<AuthUser, "id">, ref: string): Promise<ChatUpload> {
  needStorage();
  const id = uploadRef.parse(ref).slice(3);
  const meta = await readMeta(actor.id, id);
  if (!meta?.ready) throw badRequest("That attached file isn't available. Attach it again.");
  return { id, ...meta, keys: Array.from({ length: meta.parts }, (_, part) => partKey(actor.id, id, part)) };
}

/** A small attached file's bytes (photos, screenshots, CSVs, documents), checked against size and type. */
export async function readUpload(actor: Pick<AuthUser, "id">, ref: string, opts: { maxBytes: number; types?: RegExp; what: string }) {
  const up = await chatUpload(actor, ref);
  if (up.size > opts.maxBytes) throw badRequest(`The ${opts.what} is too big (${Math.round(opts.maxBytes / 1024 ** 2)} MB max).`);
  if (opts.types && !opts.types.test(up.mimeType)) throw badRequest(`That file can't be used as the ${opts.what}.`);
  const chunks = await Promise.all(up.keys.map(async key => {
    const part = await readReportObject(key);
    if (!part) throw badRequest("That attached file isn't available. Attach it again.");
    return part;
  }));
  return { body: Buffer.concat(chunks), upload: up };
}

/** All parts of an attached file as one stream (large videos), in order. */
export function uploadStream(up: ChatUpload, signal?: AbortSignal): ReadableStream<Uint8Array> {
  let part = 0;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      for (;;) {
        if (!reader) {
          if (part >= up.keys.length) return controller.close();
          reader = (await objectStream(up.keys[part++]!, signal)).getReader();
        }
        const { done, value } = await reader.read();
        if (!done) return controller.enqueue(value);
        reader = null;
      }
    },
    cancel(reason) {
      return reader?.cancel(reason);
    },
  });
}
