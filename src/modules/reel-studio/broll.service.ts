import { ListObjectsV2Command } from "@aws-sdk/client-s3";
import { config } from "../../config/index.js";
import { getStorage, objectSize, signedDownloadUrl, stableDownloadUrl } from "../../integrations/storage/storage.client.js";
import { notFound } from "../../utils/http-error.js";
import { BROLL, BROLL_CATS, BROLL_DRIVE_URL } from "./broll.catalog.js";

const PREFIX = "reels/broll/";
export const brollKey = (id: string) => `${PREFIX}${id}.mp4`;
export const brollPosterKey = (id: string) => `${PREFIX}posters/${id}.jpg`;
/** Viktor's team Drive copy of the library: only a source for `import-broll --drive`, never shown to agents. */
export const BROLL_DRIVE_FOLDER = BROLL_DRIVE_URL.split("/").pop()!;
/** Green-screen clips (#00B140 background): the renderer keys the green out so they lay over the speaker. */
export const isGreenBroll = (id: string) => BROLL.find(c => c.cid === id)?.green ?? false;

let stored: { at: number; videos: Set<string>; posters: Set<string> } | undefined;

/** Which clips (and posters) are actually in storage; one bucket listing, kept for 5 minutes. */
async function storedClips() {
  if (stored && Date.now() - stored.at < 5 * 60_000) return stored;
  const videos = new Set<string>();
  const posters = new Set<string>();
  let token: string | undefined;
  do {
    const page = await getStorage().send(new ListObjectsV2Command({ Bucket: config.storage.bucket, Prefix: PREFIX, ContinuationToken: token }));
    for (const o of page.Contents ?? []) {
      const key = o.Key ?? "";
      if (key.startsWith(`${PREFIX}posters/`) && key.endsWith(".jpg")) posters.add(key.slice(PREFIX.length + 8, -4));
      else if (key.endsWith(".mp4") && (o.Size ?? 0) > 0) videos.add(key.slice(PREFIX.length, -4));
    }
    token = page.NextContinuationToken;
  } while (token);
  stored = { at: Date.now(), videos, posters };
  return stored;
}

const normalize = (name: string) => name.normalize("NFKD").toLowerCase().replace(/[^a-z]+/g, " ").trim();
/** The catalog agent whose personal name bar / end card belongs to this Hub user (by name, ignoring case and accents). */
export function brollAgentFor(name: string | null | undefined): string | null {
  if (!name) return null;
  const want = normalize(name);
  const agents = [...new Set(BROLL.flatMap(c => c.agent ? [c.agent] : []))];
  // Exact, else first + last name (Hub names sometimes carry a middle name or initial).
  const parts = want.split(" ");
  return agents.find(a => normalize(a) === want)
    ?? agents.find(a => { const p = normalize(a).split(" "); return p[0] === parts[0] && p.at(-1) === parts.at(-1); })
    ?? null;
}

export const forgetStoredBroll = () => { stored = undefined; };

export async function brollCatalog() {
  const { videos, posters } = config.storage.isConfigured ? await storedClips() : { videos: new Set<string>(), posters: new Set<string>() };
  // Signing is local (no request per link); posters keep the same link for 6 hours (valid 6-12), so browsers reuse the images.
  const clips = await Promise.all(BROLL.map(async clip => ({
    ...clip,
    available: videos.has(clip.cid),
    thumb: posters.has(clip.cid) ? await stableDownloadUrl(brollPosterKey(clip.cid), 12 * 3600) : null,
  })));
  return { clips, categories: BROLL_CATS, available: videos.size };
}

export async function brollMedia(id: string) {
  const clip = BROLL.find(item => item.cid === id);
  if (!clip) throw notFound("B-roll clip not found.");
  const key = brollKey(clip.cid);
  const size = await objectSize(key);
  if (!size) throw notFound("This B-roll video has not been added to storage yet.");
  return { key, size, name: clip.file, mimeType: "video/mp4", green: clip.green };
}

export async function brollPreview(id: string) {
  const { key, size } = await brollMedia(id);
  return { size, url: await signedDownloadUrl(key) };
}
