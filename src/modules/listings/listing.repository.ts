// All database queries for listings and their events, metrics, suggestions and the
// ShowingTime inbox. Only the listings services call this file.
import { and, asc, count, desc, eq, gte, inArray, notInArray, or, sql, type SQL } from "drizzle-orm";
import { getOrm } from "../../db/client.js";
import { newId } from "../../utils/id.js";
import {
  homesEmails,
  type ListingEventRow,
  type ListingMetricRow,
  type ListingRow,
  type ListingSuggestionRow,
  listingEvents,
  listingMetrics,
  listings,
  listingSuggestions,
  type NewListingRow,
  type ShowingInboxRow,
  showingInbox,
  type ZillowReportRow,
  zillowReports,
} from "./listing.model.js";

const LIST_LIMIT = 300;

/** Listings this agent is on: as the listing agent or a co-listing agent. */
export function onTeamCondition(email: string): SQL {
  const e = email.toLowerCase();
  return or(eq(listings.agentEmail, e), sql`${listings.coAgents} @> ${JSON.stringify([{ email: e }])}::jsonb`)!;
}

// ---------- Listings ----------

export async function insertListing(values: Omit<NewListingRow, "id">): Promise<ListingRow> {
  const [row] = await getOrm()
    .insert(listings)
    .values({ id: newId(), ...values })
    .returning();
  return row!;
}

export async function findListingById(id: string): Promise<ListingRow | undefined> {
  const [row] = await getOrm().select().from(listings).where(eq(listings.id, id)).limit(1);
  return row;
}

export async function findListingByToken(token: string): Promise<ListingRow | undefined> {
  const [row] = await getOrm().select().from(listings).where(eq(listings.token, token)).limit(1);
  return row;
}

/** Private listing records are always scoped to a team member. */
export async function listListings(filter: { agentEmail: string }): Promise<ListingRow[]> {
  return getOrm()
    .select()
    .from(listings)
    .where(onTeamCondition(filter.agentEmail))
    .orderBy(desc(listings.createdAt))
    .limit(LIST_LIMIT);
}

/** Listings that are on the market (Coming soon / Active), for the weekly emails. */
export async function listByStatus(statuses: string[]): Promise<ListingRow[]> {
  return getOrm().select().from(listings).where(inArray(listings.status, statuses));
}

export async function listLive(): Promise<ListingRow[]> {
  return getOrm().select().from(listings).where(inArray(listings.status, ["Coming soon", "Active"]));
}

export async function updateListing(id: string, patch: Partial<Omit<NewListingRow, "id" | "createdAt">>): Promise<ListingRow | undefined> {
  const [row] = await getOrm()
    .update(listings)
    .set({ updatedAt: new Date(), ...patch }) // pass updatedAt to keep it (e.g. "seller seen")
    .where(eq(listings.id, id))
    .returning();
  return row;
}

/** Read-then-change under a row lock, so two changes at once (steps are one JSON list) can't undo each other. */
export async function changeListing(id: string, change: (l: ListingRow) => Partial<Omit<NewListingRow, "id" | "createdAt">> | undefined) {
  return getOrm().transaction(async tx => {
    const [before] = await tx.select().from(listings).where(eq(listings.id, id)).for("update");
    const patch = before && change(before);
    if (!before || !patch) return undefined;
    const [after] = await tx.update(listings).set({ updatedAt: new Date(), ...patch }).where(eq(listings.id, id)).returning();
    return { before, after: after!, patch };
  });
}

/** Every listing still in play, newest first (the office's Launch desk and the daily step ticks). */
export async function listOpen(): Promise<ListingRow[]> {
  return getOrm().select().from(listings).where(notInArray(listings.status, ["Closed", "Withdrawn"])).orderBy(desc(listings.createdAt)).limit(LIST_LIMIT);
}

/** Bumps updated_at (the seller page shows "updated …"). */
export async function touchListing(id: string): Promise<void> {
  await getOrm().update(listings).set({ updatedAt: new Date() }).where(eq(listings.id, id));
}

/** Events, metrics and suggestions go with it (ON DELETE CASCADE). */
export async function deleteListing(id: string): Promise<void> {
  await getOrm().delete(listings).where(eq(listings.id, id));
}

// ---------- Events ----------

export async function listEvents(listingId: string): Promise<ListingEventRow[]> {
  return getOrm().select().from(listingEvents).where(eq(listingEvents.listingId, listingId)).orderBy(desc(listingEvents.createdAt));
}

export async function countPendingEvents(listingId: string): Promise<number> {
  const [row] = await getOrm().select({ total: count() }).from(listingEvents)
    .where(and(eq(listingEvents.listingId, listingId), eq(listingEvents.status, "pending")));
  return row?.total ?? 0;
}

/** Kind + status of every event for many listings at once (list-page counters). */
export async function eventSummaries(listingIds: string[]): Promise<Pick<ListingEventRow, "listingId" | "kind" | "status">[]> {
  if (!listingIds.length) return [];
  return getOrm()
    .select({ listingId: listingEvents.listingId, kind: listingEvents.kind, status: listingEvents.status })
    .from(listingEvents)
    .where(inArray(listingEvents.listingId, listingIds));
}

export async function insertEvent(values: Omit<typeof listingEvents.$inferInsert, "id">): Promise<ListingEventRow> {
  const [row] = await getOrm()
    .insert(listingEvents)
    .values({ id: newId(), ...values })
    .returning();
  return row!;
}

export async function findEventById(id: string): Promise<ListingEventRow | undefined> {
  const [row] = await getOrm().select().from(listingEvents).where(eq(listingEvents.id, id)).limit(1);
  return row;
}

export async function updateEvent(id: string, patch: Partial<Pick<ListingEventRow, "status" | "body">>): Promise<ListingEventRow | undefined> {
  const [row] = await getOrm()
    .update(listingEvents)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(listingEvents.id, id))
    .returning();
  return row;
}

export async function deleteEvent(id: string): Promise<void> {
  await getOrm().delete(listingEvents).where(eq(listingEvents.id, id));
}

// ---------- Weekly metrics ----------

export async function listMetrics(listingId: string): Promise<ListingMetricRow[]> {
  return getOrm().select().from(listingMetrics).where(eq(listingMetrics.listingId, listingId)).orderBy(asc(listingMetrics.weekOf));
}

export async function metricsForWeek(listingIds: string[], weekOf: string): Promise<ListingMetricRow[]> {
  if (!listingIds.length) return [];
  return getOrm()
    .select()
    .from(listingMetrics)
    .where(and(inArray(listingMetrics.listingId, listingIds), eq(listingMetrics.weekOf, weekOf)));
}

export async function findMetric(listingId: string, weekOf: string): Promise<ListingMetricRow | undefined> {
  const [row] = await getOrm()
    .select()
    .from(listingMetrics)
    .where(and(eq(listingMetrics.listingId, listingId), eq(listingMetrics.weekOf, weekOf)))
    .limit(1);
  return row;
}

type MetricValues = Omit<typeof listingMetrics.$inferInsert, "id" | "listingId" | "weekOf" | "createdAt" | "updatedAt">;

/** Replaces the whole row for that week (same as Convex's db.replace). */
export async function upsertMetric(listingId: string, weekOf: string, values: MetricValues): Promise<void> {
  const full = {
    zillowViews: null, zillowSaves: null, mlsSaved: null, mlsMaybe: null, mlsNotInterested: null,
    adViews: null, adClicks: null, reelViews: null, tiktokViews: null, fbViews: null, youtubeViews: null,
    homesViews: null, homesFavorites: null,
    auto: [], zillowDays: null,
    ...values,
  };
  await getOrm()
    .insert(listingMetrics)
    .values({ id: newId(), listingId, weekOf, ...full })
    .onConflictDoUpdate({ target: [listingMetrics.listingId, listingMetrics.weekOf], set: { ...full, updatedAt: new Date() } });
}

// ---------- Suggestions ----------

export async function listSuggestions(listingId: string): Promise<ListingSuggestionRow[]> {
  return getOrm()
    .select()
    .from(listingSuggestions)
    .where(eq(listingSuggestions.listingId, listingId))
    .orderBy(asc(listingSuggestions.createdAt));
}

export async function insertSuggestions(values: Omit<typeof listingSuggestions.$inferInsert, "id">[]): Promise<ListingSuggestionRow[]> {
  if (!values.length) return [];
  return getOrm()
    .insert(listingSuggestions)
    .values(values.map(v => ({ id: newId(), ...v })))
    .returning();
}

export async function findSuggestionById(id: string): Promise<ListingSuggestionRow | undefined> {
  const [row] = await getOrm().select().from(listingSuggestions).where(eq(listingSuggestions.id, id)).limit(1);
  return row;
}

export async function updateSuggestion(
  id: string,
  patch: Partial<Pick<ListingSuggestionRow, "title" | "why" | "action" | "status" | "approvedAt">>,
): Promise<ListingSuggestionRow | undefined> {
  const [row] = await getOrm()
    .update(listingSuggestions)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(listingSuggestions.id, id))
    .returning();
  return row;
}

export async function approveSuggestions(ids: string[], at: Date): Promise<void> {
  if (!ids.length) return;
  await getOrm().update(listingSuggestions).set({ approvedAt: at, updatedAt: at }).where(inArray(listingSuggestions.id, ids));
}

export async function deleteSuggestion(id: string): Promise<void> {
  await getOrm().delete(listingSuggestions).where(eq(listingSuggestions.id, id));
}

// ---------- ShowingTime inbox ----------

export async function listInbox(limit = 50): Promise<ShowingInboxRow[]> {
  return getOrm().select().from(showingInbox).orderBy(desc(showingInbox.createdAt)).limit(limit);
}

export async function findInboxById(id: string): Promise<ShowingInboxRow | undefined> {
  const [row] = await getOrm().select().from(showingInbox).where(eq(showingInbox.id, id)).limit(1);
  return row;
}

export async function deleteInbox(id: string): Promise<void> {
  await getOrm().delete(showingInbox).where(eq(showingInbox.id, id));
}

// ---------- Zillow daily report emails ----------

export async function listingsByAddressKey(key: string): Promise<ListingRow[]> {
  return getOrm().select().from(listings).where(eq(listings.addressKey, key));
}

/** Which of these email ids are already saved (so a scan skips them). */
export async function knownZillowExternalIds(ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await getOrm().select({ externalId: zillowReports.externalId }).from(zillowReports).where(inArray(zillowReports.externalId, ids));
  return new Set(rows.map(r => r.externalId));
}

/** One row per address per day; a later email for the same day replaces the numbers. Returns false when unchanged. */
export async function upsertZillowReport(values: { addressKey: string; address: string; day: string; views: number; saves: number; externalId: string }): Promise<boolean> {
  const [cur] = await getOrm().select().from(zillowReports).where(and(eq(zillowReports.addressKey, values.addressKey), eq(zillowReports.day, values.day))).limit(1);
  if (cur && cur.views === values.views && cur.saves === values.saves) return false;
  await getOrm()
    .insert(zillowReports)
    .values({ id: newId(), ...values, address: values.address.slice(0, 200) })
    .onConflictDoUpdate({ target: [zillowReports.addressKey, zillowReports.day], set: { views: values.views, saves: values.saves, externalId: values.externalId, updatedAt: new Date() } });
  return true;
}

export async function zillowReportsSince(addressKey: string, day: string): Promise<ZillowReportRow[]> {
  return getOrm().select().from(zillowReports).where(and(eq(zillowReports.addressKey, addressKey), gte(zillowReports.day, day))).orderBy(asc(zillowReports.day));
}

export async function recentZillowReports(addressKey: string, limit = 14): Promise<ZillowReportRow[]> {
  return getOrm().select().from(zillowReports).where(eq(zillowReports.addressKey, addressKey)).orderBy(desc(zillowReports.day)).limit(limit);
}

// ---------- Homes.com emails ----------

/** Emails already on a listing. Unmatched ones are left out, so the scan tries them again. */
export async function matchedHomesEmails(ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await getOrm().select({ externalId: homesEmails.externalId }).from(homesEmails).where(and(inArray(homesEmails.externalId, ids), eq(homesEmails.status, "matched")));
  return new Set(rows.map(r => r.externalId));
}

export async function saveHomesEmail(values: Omit<typeof homesEmails.$inferInsert, "id">): Promise<void> {
  const { listingId, status, note } = values;
  await getOrm().insert(homesEmails).values({ id: newId(), ...values })
    .onConflictDoUpdate({ target: homesEmails.externalId, set: { listingId, status, note, updatedAt: new Date() } });
}

export async function eventExists(externalId: string): Promise<boolean> {
  const [row] = await getOrm().select({ id: listingEvents.id }).from(listingEvents).where(eq(listingEvents.externalId, externalId)).limit(1);
  return !!row;
}

// ---------- ShowingTime emails ----------

export async function findListingByMls(mls: string): Promise<ListingRow | undefined> {
  const [row] = await getOrm().select().from(listings).where(eq(listings.mlsNumber, mls)).limit(1);
  return row;
}

/** Email ids already filed as a listing event or waiting in the showing inbox. */
export async function knownShowingExternalIds(ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const [events, inbox] = await Promise.all([
    getOrm().select({ externalId: listingEvents.externalId }).from(listingEvents).where(inArray(listingEvents.externalId, ids)),
    getOrm().select({ externalId: showingInbox.externalId }).from(showingInbox).where(inArray(showingInbox.externalId, ids)),
  ]);
  return new Set([...events, ...inbox].map(r => r.externalId).filter((x): x is string => !!x));
}

export async function insertInbox(values: { externalId: string; subject: string; address: string; mls: string | null; parsed: unknown }): Promise<void> {
  await getOrm().insert(showingInbox).values({ id: newId(), ...values }).onConflictDoNothing({ target: showingInbox.externalId });
}
