// Launch desk rules with no database or network, so they are easy to test.
import type { ListingRow } from "../listings/listing.model.js";
import { addDays } from "./launch-status.js";

export const MEDIA_TYPES: Record<string, { ext: string; kind: "photo" | "video" }> = {
  "image/jpeg": { ext: "jpg", kind: "photo" },
  "image/png": { ext: "png", kind: "photo" },
  "image/webp": { ext: "webp", kind: "photo" },
  "video/mp4": { ext: "mp4", kind: "video" },
  "video/quicktime": { ext: "mov", kind: "video" },
  "video/x-m4v": { ext: "m4v", kind: "video" },
};
export const MAX_FILE_BYTES = 50 * 1024 * 1024; // the storage plan's limit per file
export const MAX_FILES = 150;
export const mediaFolder = (listingId: string) => `listing-media/${listingId}/`;

export type DeskTask = { key: "mls" | "active" | "tan"; label: string; ready: boolean; why?: string };
type DeskListing = Pick<ListingRow, "status" | "mlsNumber" | "mlsStatus" | "liveDate" | "tanAt" | "copy">;

const isLive = (status: string) => status === "Active" || status === "Under contract";

/** What the office still has to do for one listing. */
export function deskTasks(l: DeskListing, photos: number, today: string): DeskTask[] {
  const tasks: DeskTask[] = [];
  if (!l.mlsNumber) {
    const missing = [!photos && "photos", !l.copy.approvedAt && "approved copy"].filter(Boolean).join(" + ");
    tasks.push(isLive(l.status)
      ? { key: "mls", label: "Already live: type its MLS # into the Hub", ready: true }
      : { key: "mls", label: "Enter in MLS (Private or Active)", ready: !missing, ...(missing ? { why: `Waiting on the agent: ${missing}` } : {}) });
  } else if (l.mlsStatus !== "Active" && !isLive(l.status)) {
    const due = !!l.liveDate && l.liveDate <= today;
    tasks.push({ key: "active", label: l.liveDate ? `Switch to Active in MLS on ${l.liveDate}` : "Switch to Active in MLS (no live date set)", ready: due, ...(due ? {} : { why: "Not yet" }) });
  }
  if (!l.tanAt && (l.status === "Preparing" || l.status === "Coming soon")) {
    const ready = !!l.copy.tan || !!l.copy.approvedAt;
    tasks.push({ key: "tan", label: "Add to Top Agent Network as Coming Soon", ready, ...(ready ? {} : { why: "Waiting on the Top Agent Network text" }) });
  }
  return tasks;
}


/** Launch steps that are done by date alone. Notes show on the seller page. */
export function dateTicks(l: Pick<ListingRow, "status" | "liveDate">, today: string, openHouseHeld: boolean): { key: string; note: string }[] {
  const out: { key: string; note: string }[] = [];
  if (l.liveDate && isLive(l.status)) {
    if (addDays(l.liveDate, 7) <= today) out.push({ key: "day7", note: "Week 1 results are on this page" });
    if (addDays(l.liveDate, 14) <= today) out.push({ key: "day14", note: "Two-week checkpoint reached" });
  }
  if (openHouseHeld) out.push({ key: "openHouse", note: "Open house held" });
  return out;
}
