// Listing change log for the Morning report. Best-effort: never fails the listing save.
import { getOrm } from "../../db/client.js";
import { newId } from "../../utils/id.js";
import { logger } from "../../utils/logger.js";
import { listingChanges } from "./morning-report.model.js";
import type { ChangeField } from "./morning-report.types.js";

type Tracked = { priceCents: number | null; status: string; liveDate: string | null; mlsNumber: string | null };
export type ListingChange = { field: ChangeField; oldValue: string | null; newValue: string | null };

const FIELDS: [keyof Tracked, ChangeField][] = [["priceCents", "price"], ["status", "status"], ["liveDate", "liveDate"], ["mlsNumber", "mlsNumber"]];
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));

/** The tracked fields `patch` actually changes (undefined = not sent; null = cleared). */
export function diffListing(before: Tracked, patch: Partial<Tracked>): ListingChange[] {
  const out: ListingChange[] = [];
  for (const [key, field] of FIELDS) {
    if (patch[key] === undefined) continue;
    const oldValue = str(before[key]);
    const newValue = str(patch[key]);
    if (oldValue !== newValue) out.push({ field, oldValue, newValue });
  }
  return out;
}

export async function recordListingChanges(listingId: string, changes: ListingChange[], source: "agent" | "zillow", byEmail?: string) {
  if (!changes.length) return;
  try {
    await getOrm()
      .insert(listingChanges)
      .values(changes.map(c => ({ id: newId(), listingId, source, byEmail: byEmail ?? null, ...c })));
  } catch (e) {
    logger.warn("morning-report: listing change not logged", { listingId, error: String(e).slice(0, 200) });
  }
}
