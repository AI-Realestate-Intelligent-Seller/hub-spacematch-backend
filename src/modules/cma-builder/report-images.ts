// Photos for the CMA report, as data: URIs. The report page is sandboxed (CSP img-src data:) and the PDF is printed
// by a browser with no network access, so every image is read from storage and embedded in the HTML.
import { signedDownloadUrl } from "../../integrations/storage/storage.client.js";
import { logger } from "../../utils/logger.js";
import { cmaHeadshotKey, findReportAgentProfile } from "../users/user.service.js";
import type { CmaComparableRow, CmaReportRow } from "./cma-builder.model.js";
import { dedupeKey } from "./engine/normalize.js";

export const STORAGE_PREFIX = "storage:";
const MAX_IMAGES = 24;

export function canShareComparablePhotos(report: CmaReportRow) {
  const { showPortalPhotos, showCompAddressesToSeller, shareComparablePhotos } = report.content;
  return showPortalPhotos !== false && showCompAddressesToSeller !== false && shareComparablePhotos === true;
}

/** Match an already stored portal photo without replacing the comparable's sale data. */
export function comparablePhotoKey(report: CmaReportRow, comp: CmaComparableRow): string | undefined {
  if (comp.imageUrl?.startsWith(STORAGE_PREFIX)) return comp.imageUrl.slice(STORAGE_PREFIX.length);
  const portals = report.content.portals;
  if (!portals?.compPhotos) return undefined;
  const price = comp.status === "sold" ? comp.soldPrice : comp.listPrice;
  for (const page of portals.pages) {
    for (const listing of page.comps) {
      if (!listing.photoUrl || listing.status !== comp.status) continue;
      const photo = portals.compPhotos[listing.photoUrl];
      if (!photo) continue;
      if (listing.soldDate && comp.soldDate && listing.soldDate !== comp.soldDate) continue;
      if (comp.sourceUrl && listing.url === comp.sourceUrl) return photo;
      if (!comp.zip || !listing.zip || dedupeKey(listing.address, listing.zip) !== comp.dedupeKey || price == null || listing.price !== price) continue;
      return photo;
    }
  }
  return undefined;
}

export type ReportAgent = {
  name?: string;
  title: string | null;
  bio: string | null;
  licenseNo: string | null;
  phone: string | null;
  portrait: string | null;
};

export async function loadReportAgent(email: string): Promise<ReportAgent | null> {
  const agent = await findReportAgentProfile(email);
  if (!agent) return null;
  const { id, name, title, bio, licenseNo, phone, photoKey } = agent;
  const portrait = await dataUri(cmaHeadshotKey(id), 3000) ?? (photoKey ? await dataUri(photoKey, 3000) : null);
  return { name, title, bio, licenseNo, phone, portrait };
}

async function dataUri(key: string, timeoutMs: number): Promise<string | null> {
  try {
    const r = await fetch(await signedDownloadUrl(key, 300), { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) return null;
    const type = r.headers.get("content-type")?.split(";")[0] ?? "image/jpeg";
    if (!type.startsWith("image/")) return null;
    return `data:${type};base64,${Buffer.from(await r.arrayBuffer()).toString("base64")}`;
  } catch (e) {
    logger.warn("cma report image not loaded", { key, error: String(e) });
    return null;
  }
}

/** Storage key → data URI, for the subject photos and the selected comparables' photos. */
export async function loadReportImages(report: CmaReportRow, comps: CmaComparableRow[], timeoutMs = 15_000): Promise<Record<string, string>> {
  // Every subject photo (the report shows them all), plus up to MAX_IMAGES comparable photos.
  const keys = [
    ...(report.content.portals?.photos ?? []).map(p => p.key),
    ...comps.filter(c => c.selected).flatMap(c => {
      const key = comparablePhotoKey(report, c);
      return key ? [key] : [];
    }).slice(0, MAX_IMAGES),
  ];
  const out: Record<string, string> = {};
  const loaded = await Promise.all([...new Set(keys)].map(async k => [k, await dataUri(k, timeoutMs)] as const));
  for (const [k, v] of loaded) if (v) out[k] = v;
  return out;
}
