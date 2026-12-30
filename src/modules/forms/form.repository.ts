import { and, count, desc, eq, inArray } from "drizzle-orm";
import { getOrm } from "../../db/client.js";
import { formSubmissions } from "./form.model.js";

function signins(listingId: string) {
  return and(eq(formSubmissions.listingId, listingId), eq(formSubmissions.formId, "open-house-signin"));
}

export function listSignins(listingId: string) {
  return getOrm().select({
    id: formSubmissions.id,
    name: formSubmissions.contactName,
    at: formSubmissions.createdAt,
    status: formSubmissions.status,
  }).from(formSubmissions).where(signins(listingId)).orderBy(desc(formSubmissions.createdAt));
}

/** One open house's guests, newest first (the host's live board). */
export function listOpenHouseGuests(openHouseId: string) {
  return getOrm().select({
    id: formSubmissions.id,
    name: formSubmissions.contactName,
    phone: formSubmissions.contactPhone,
    email: formSubmissions.contactEmail,
    code: formSubmissions.checkCode,
    via: formSubmissions.signinVia,
    answers: formSubmissions.answers,
    at: formSubmissions.createdAt,
  }).from(formSubmissions).where(eq(formSubmissions.openHouseId, openHouseId)).orderBy(desc(formSubmissions.createdAt));
}

export async function countSignins(listingId: string) {
  const [row] = await getOrm().select({ total: count() }).from(formSubmissions).where(signins(listingId));
  return row?.total ?? 0;
}

/** Open house guests per listing. */
export async function countSigninsFor(listingIds: string[]): Promise<Map<string, number>> {
  if (!listingIds.length) return new Map();
  const rows = await getOrm().select({ id: formSubmissions.listingId, total: count() }).from(formSubmissions)
    .where(and(inArray(formSubmissions.listingId, listingIds), eq(formSubmissions.formId, "open-house-signin"))).groupBy(formSubmissions.listingId);
  return new Map(rows.map(r => [r.id!, r.total]));
}
