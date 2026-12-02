// Photos for the CMA report, as data: URIs. The report page is sandboxed (CSP img-src data:) and the PDF is printed
// by a browser with no network access, so every image is read from storage and embedded in the HTML.
import { signedDownloadUrl } from "../../integrations/storage/storage.client.js";
import { logger } from "../../utils/logger.js";
import type { CmaComparableRow, CmaReportRow } from "./cma-builder.model.js";

export const STORAGE_PREFIX = "storage:";
const MAX_IMAGES = 24;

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
    ...[
      ...Object.values(report.content.portals?.compPhotos ?? {}),
      ...comps.filter(c => c.selected && c.imageUrl?.startsWith(STORAGE_PREFIX)).map(c => c.imageUrl!.slice(STORAGE_PREFIX.length)),
    ].slice(0, MAX_IMAGES),
  ];
  const out: Record<string, string> = {};
  const loaded = await Promise.all([...new Set(keys)].map(async k => [k, await dataUri(k, timeoutMs)] as const));
  for (const [k, v] of loaded) if (v) out[k] = v;
  return out;
}
