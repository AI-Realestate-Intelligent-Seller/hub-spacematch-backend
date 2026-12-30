// Database access for listing media.
import { and, asc, count, eq, inArray } from "drizzle-orm";
import { getOrm } from "../../db/client.js";
import { listingMedia, type NewListingMediaRow } from "./launch-desk.model.js";

export const listMedia = (listingId: string) =>
  getOrm().select().from(listingMedia).where(eq(listingMedia.listingId, listingId)).orderBy(asc(listingMedia.createdAt), asc(listingMedia.name));

export async function findMedia(id: string) {
  const [m] = await getOrm().select().from(listingMedia).where(eq(listingMedia.id, id));
  return m;
}

/** False when this file was already added (a repeated request). */
export async function addMedia(row: NewListingMediaRow): Promise<boolean> {
  return (await getOrm().insert(listingMedia).values(row).onConflictDoNothing().returning({ id: listingMedia.id })).length > 0;
}

export const deleteMedia = (id: string) => getOrm().delete(listingMedia).where(eq(listingMedia.id, id));

export async function countPhotos(listingId: string): Promise<number> {
  const [r] = await getOrm().select({ n: count() }).from(listingMedia).where(and(eq(listingMedia.listingId, listingId), eq(listingMedia.kind, "photo")));
  return r?.n ?? 0;
}

/** Photo and video counts for many listings (the desk). */
export async function mediaCounts(listingIds: string[]) {
  if (!listingIds.length) return new Map<string, { photos: number; videos: number }>();
  const rows = await getOrm().select({ id: listingMedia.listingId, kind: listingMedia.kind, n: count() }).from(listingMedia)
    .where(inArray(listingMedia.listingId, listingIds)).groupBy(listingMedia.listingId, listingMedia.kind);
  const out = new Map<string, { photos: number; videos: number }>();
  for (const r of rows) {
    const c = out.get(r.id) ?? { photos: 0, videos: 0 };
    c[r.kind === "photo" ? "photos" : "videos"] = r.n;
    out.set(r.id, c);
  }
  return out;
}
