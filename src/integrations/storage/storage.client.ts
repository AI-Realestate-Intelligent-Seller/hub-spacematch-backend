// File storage through the S3 API (Supabase Storage today, Cloudflare R2 possible later).
// Modules never import the AWS SDK directly; they use this adapter.
import { CopyObjectCommand, DeleteObjectCommand, GetObjectCommand, HeadBucketCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { config } from "../../config/index.js";
import { serviceUnavailable } from "../../utils/http-error.js";

let client: S3Client | undefined;

export function getStorage(): S3Client {
  const s = config.storage;
  if (!s.isConfigured || !s.endpoint || !s.accessKeyId || !s.secretAccessKey) {
    throw serviceUnavailable("File storage is not configured (STORAGE_S3_* variables are empty).");
  }
  client ??= new S3Client({
    endpoint: s.endpoint,
    region: s.region,
    requestChecksumCalculation: "WHEN_REQUIRED", // Presigned uploads have no body at signing time.
    forcePathStyle: true, // required by Supabase Storage's S3 endpoint
    credentials: { accessKeyId: s.accessKeyId, secretAccessKey: s.secretAccessKey },
  });
  return client;
}

/** Health check: confirms the keys work and the bucket exists. Returns latency in ms. */
export async function pingStorage(): Promise<number> {
  const started = Date.now();
  await getStorage().send(new HeadBucketCommand({ Bucket: config.storage.bucket }));
  return Date.now() - started;
}

/** Saves a file (private bucket). `key` is the path inside the bucket, e.g. "feedback/<user>/<id>.png". */
export async function putObject(key: string, body: Buffer, contentType: string, signal?: AbortSignal): Promise<void> {
  await withStorageRetry(() => getStorage().send(new PutObjectCommand({ Bucket: config.storage.bucket, Key: key, Body: body, ContentType: contentType }), { abortSignal: signal }));
}

/**
 * Supabase Storage sometimes answers with an HTML/JSON error page (a gateway hiccup) that the AWS SDK can't read
 * ("XML parse error"). Those are retried twice; the final error says what storage actually answered.
 */
export async function withStorageRetry<T>(call: () => Promise<T>, delayMs = 1500): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (error) {
      const e = error as Error & { $response?: { statusCode?: number; body?: unknown } };
      if (!/XML parse error|Deserialization error/i.test(e.message ?? "")) throw error;
      if (attempt < 3) {
        await new Promise(resolve => setTimeout(resolve, delayMs * attempt));
        continue;
      }
      const status = e.$response?.statusCode ?? "an unreadable reply";
      const body = typeof e.$response?.body === "string" ? ` (${e.$response.body.replace(/\s+/g, " ").slice(0, 120)})` : "";
      throw new Error(`Storage answered ${status}${body} three times; it may be briefly unavailable.`, { cause: error });
    }
  }
}

export async function readReportObject(key: string): Promise<Buffer | null> {
  try {
    const result = await getStorage().send(new GetObjectCommand({ Bucket: config.storage.bucket, Key: key }), { abortSignal: AbortSignal.timeout(15_000) });
    if (!result.Body) throw new Error("Report file has no body.");
    return Buffer.from(await result.Body.transformToByteArray());
  } catch (error) {
    if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return null;
    throw error;
  }
}

/** A temporary link to view a private file (default 1 hour). */
export async function signedDownloadUrl(key: string, expiresInSeconds = 3600, filename?: string): Promise<string> {
  return getSignedUrl(getStorage(), new GetObjectCommand({ Bucket: config.storage.bucket, Key: key, ResponseContentDisposition: filename ? `attachment; filename="${filename}"` : undefined }), { expiresIn: expiresInSeconds });
}

/** A temporary link that opens the file in the browser (e.g. a PDF in its viewer) instead of downloading it. */
export async function signedViewUrl(key: string, expiresInSeconds: number, filename: string, contentType: string): Promise<string> {
  return getSignedUrl(getStorage(), new GetObjectCommand({ Bucket: config.storage.bucket, Key: key, ResponseContentType: contentType,
    ResponseContentDisposition: `inline; filename="${filename}"` }), { expiresIn: expiresInSeconds });
}

/**
 * A temporary link that stays the same for up to half its life (valid for between half and all of `expiresInSeconds`),
 * so the browser keeps the image it already has instead of downloading it again under a new link.
 */
export async function stableDownloadUrl(key: string, expiresInSeconds: number): Promise<string> {
  const step = (expiresInSeconds * 1000) / 2;
  const signingDate = new Date(Math.floor(Date.now() / step) * step);
  return getSignedUrl(getStorage(), new GetObjectCommand({ Bucket: config.storage.bucket, Key: key }), { expiresIn: expiresInSeconds, signingDate });
}

export async function deleteObject(key: string): Promise<void> {
  await getStorage().send(new DeleteObjectCommand({ Bucket: config.storage.bucket, Key: key }));
}

/** Every file whose key starts with `prefix`, with when it was last written. */
export async function* listObjects(prefix: string): AsyncGenerator<{ key: string; modified: Date }> {
  let token: string | undefined;
  do {
    const page = await getStorage().send(new ListObjectsV2Command({ Bucket: config.storage.bucket, Prefix: prefix, ContinuationToken: token }));
    for (const o of page.Contents ?? []) if (o.Key && o.LastModified) yield { key: o.Key, modified: o.LastModified };
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
}

/** Deletes every file whose key starts with `prefix` (a folder such as "chat-uploads/<user id>/"). Returns how many.
 *  Throws if the storage can't be listed or a file can't be deleted, so the caller knows something is left. */
export async function deletePrefix(prefix: string): Promise<number> {
  if (!prefix.endsWith("/") || prefix.length < 3) throw new Error(`Refusing to delete "${prefix}": only a folder path ending in "/".`);
  let deleted = 0;
  let token: string | undefined;
  do {
    const page = await getStorage().send(new ListObjectsV2Command({ Bucket: config.storage.bucket, Prefix: prefix, ContinuationToken: token }));
    const keys = (page.Contents ?? []).map(o => o.Key).filter((k): k is string => !!k && k.startsWith(prefix));
    // One by one, 8 at a time: batch delete (DeleteObjects) isn't dependable on every S3-compatible store.
    for (let i = 0; i < keys.length; i += 8) {
      await Promise.all(keys.slice(i, i + 8).map(k => withStorageRetry(() => deleteObject(k))));
      deleted += Math.min(8, keys.length - i);
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return deleted;
}

/** Copies a stored file to another key inside the bucket (no bytes through the API). */
export async function copyObject(from: string, to: string, contentType?: string): Promise<void> {
  await withStorageRetry(() => getStorage().send(new CopyObjectCommand({
    Bucket: config.storage.bucket, Key: to, CopySource: `${config.storage.bucket}/${encodeURIComponent(from).replaceAll("%2F", "/")}`,
    ...(contentType ? { ContentType: contentType, MetadataDirective: "REPLACE" as const } : {}),
  })));
}

/** A stored file's bytes as a web stream (large files: never held in memory). */
export async function objectStream(key: string, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
  const result = await getStorage().send(new GetObjectCommand({ Bucket: config.storage.bucket, Key: key }), { abortSignal: signal });
  if (!result.Body) throw new Error("Stored file has no body.");
  return result.Body.transformToWebStream();
}

/** A temporary link the browser can PUT one file to (big files go straight to storage, not through the API). */
export async function signedUploadUrl(key: string, contentType: string, expiresInSeconds = 900): Promise<string> {
  return getSignedUrl(getStorage(), new PutObjectCommand({ Bucket: config.storage.bucket, Key: key, ContentType: contentType }), { expiresIn: expiresInSeconds });
}

/** Size of a stored file in bytes, or null when it doesn't exist. */
export async function objectSize(key: string): Promise<number | null> {
  try {
    const r = await getStorage().send(new HeadObjectCommand({ Bucket: config.storage.bucket, Key: key }));
    return r.ContentLength ?? 0;
  } catch {
    return null;
  }
}


/** Checks a report artifact while keeping missing files distinct from storage downtime. */
export async function reportObjectExists(key: string): Promise<boolean> {
  try {
    await getStorage().send(new HeadObjectCommand({ Bucket: config.storage.bucket, Key: key }), { abortSignal: AbortSignal.timeout(5000) });
    return true;
  } catch (error) {
    if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return false;
    throw serviceUnavailable("Report storage is temporarily unavailable. Try again shortly.");
  }
}
