// All database queries for the CMA Builder. Only cma-builder services call this file.
import { and, desc, eq, gte, inArray, lt, ne, notInArray, sql } from "drizzle-orm";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { newId } from "../../utils/id.js";
import { jobs } from "../jobs/job.model.js";
import { listings } from "../listings/listing.model.js";
import { onTeamCondition } from "../listings/listing.repository.js";
import {
  type CmaComparableRow,
  type CmaLogRow,
  type CmaMarketSnapshotRow,
  type CmaReportRow,
  type CmaReportLinkRow,
  type CmaShareRow,
  cmaComparables,
  cmaLogs,
  cmaMarketSnapshots,
  cmaReports,
  cmaReportLinks,
  cmaShares,
  type NewCmaComparableRow,
  type NewCmaReportRow,
} from "./cma-builder.model.js";
import { OPEN_STATUSES, type ReportStatus, type ReportType } from "./cma-builder.types.js";

type ReportPatch = Partial<Omit<NewCmaReportRow, "id" | "listingId" | "createdAt">>;
const visibleComparables = (reportId: string) => and(
  eq(cmaComparables.reportId, reportId),
  config.cmaBuilder.devFixtures ? undefined : eq(cmaComparables.isFixture, false),
);

// ---------- Reports ----------

export async function insertReport(values: Omit<NewCmaReportRow, "id">): Promise<CmaReportRow> {
  const [row] = await getOrm()
    .insert(cmaReports)
    .values({ id: newId(), ...values })
    .returning();
  return row!;
}

export function copyReport(values: Omit<NewCmaReportRow, "id">, sourceId: string) {
  return getOrm().transaction(async tx => {
    const [report] = await tx.insert(cmaReports).values({ id: newId(), ...values }).returning();
    const source = await tx.select().from(cmaComparables).where(visibleComparables(sourceId));
    if (source.length) {
      await tx.insert(cmaComparables).values(source.map(({ id: _id, reportId: _reportId, createdAt: _created, updatedAt: _updated, ...comp }) => ({
        ...comp, id: newId(), reportId: report!.id,
      })));
    }
    return report!;
  });
}

export async function findReport(id: string): Promise<CmaReportRow | undefined> {
  const [row] = await getOrm().select().from(cmaReports).where(eq(cmaReports.id, id)).limit(1);
  return row;
}

/** A new report headshot changes the rendered content of the agent's editable versions. */
export async function invalidateAgentDraftExports(email: string) {
  const db = getOrm();
  await db.update(cmaReports).set({ updatedAt: new Date() }).where(and(
    inArray(cmaReports.status, ["draft", "ready_for_review"]),
    inArray(cmaReports.listingId, db.select({ id: listings.id }).from(listings).where(eq(listings.agentEmail, email.toLowerCase()))),
  ));
}

export async function lockReport(id: string, db: Pick<ReturnType<typeof getOrm>, "select">) {
  const [row] = await db.select().from(cmaReports).where(eq(cmaReports.id, id)).for("update");
  return row;
}

/** Updates only while the report is in one of `onlyIf` (when given). Returns undefined if it wasn't. */
export async function updateReport(id: string, patch: ReportPatch, onlyIf?: ReportStatus[], db: Pick<ReturnType<typeof getOrm>, "update"> = getOrm()): Promise<CmaReportRow | undefined> {
  const [row] = await db
    .update(cmaReports)
    .set({ ...patch, updatedAt: new Date() })
    .where(onlyIf ? and(eq(cmaReports.id, id), inArray(cmaReports.status, onlyIf)) : eq(cmaReports.id, id))
    .returning();
  return row;
}

/** Agent-requested CMAs (not refreshes or revisions) since a date, with the listing's agent: for the monthly limits. */
export function listRequestedSince(since: Date) {
  return getOrm().select({
    status: cmaReports.status,
    progressNote: cmaReports.progressNote,
    agentName: listings.agentName,
    agentEmail: listings.agentEmail,
  }).from(cmaReports)
    .innerJoin(listings, eq(listings.id, cmaReports.listingId))
    .where(and(eq(cmaReports.trigger, "request"), gte(cmaReports.createdAt, since)));
}

/** Every report waiting for an admin's OK (limits on), oldest first. */
export function listAwaitingApproval() {
  return getOrm().select().from(cmaReports).where(eq(cmaReports.status, "approval")).orderBy(cmaReports.createdAt);
}

export function listRequestSummaries(agentEmail?: string) {
  return getOrm().select({
    id: cmaReports.id,
    listingId: cmaReports.listingId,
    address: sql<string>`${cmaReports.subject}->>'address'`,
    status: cmaReports.status,
    progressNote: cmaReports.progressNote,
    provider: cmaReports.provider,
    version: cmaReports.version,
    requestedByName: cmaReports.requestedByName,
    agentName: listings.agentName,
    createdAt: cmaReports.createdAt,
  }).from(cmaReports)
    .innerJoin(listings, eq(listings.id, cmaReports.listingId))
    .where(agentEmail === undefined ? undefined : onTeamCondition(agentEmail))
    .orderBy(desc(cmaReports.createdAt), desc(cmaReports.id));
}

export async function listReports(listingId: string, db: Pick<ReturnType<typeof getOrm>, "select"> = getOrm()): Promise<CmaReportRow[]> {
  return db.select().from(cmaReports).where(eq(cmaReports.listingId, listingId)).orderBy(desc(cmaReports.version));
}

export async function findOpenReport(listingId: string): Promise<CmaReportRow | undefined> {
  const [row] = await getOrm()
    .select()
    .from(cmaReports)
    .where(and(eq(cmaReports.listingId, listingId), inArray(cmaReports.status, OPEN_STATUSES)))
    .limit(1);
  return row;
}

/** Listings that already have a CMA under way (queued, waiting for approval, collecting or in review), with its status. */
export async function openReportStatuses(): Promise<Map<string, string>> {
  const rows = await getOrm().select({ listingId: cmaReports.listingId, status: cmaReports.status }).from(cmaReports).where(inArray(cmaReports.status, OPEN_STATUSES));
  return new Map(rows.map(r => [r.listingId, r.status]));
}

/** Reports of one kind: seller listing reports (also the old ones with no type) or buyer offer reviews. */
const ofType = (type: ReportType) => sql`coalesce(${cmaReports.content}->>'reportType', 'seller') = ${type}`;

/** The latest published report of a kind; seller by default (buyer offer reviews never reach the seller). */
export async function latestPublished(listingId: string, type: ReportType = "seller"): Promise<CmaReportRow | undefined> {
  const [row] = await getOrm()
    .select()
    .from(cmaReports)
    .where(and(eq(cmaReports.listingId, listingId), eq(cmaReports.status, "published"), ofType(type)))
    .orderBy(desc(cmaReports.publishedAt))
    .limit(1);
  return row;
}

export async function nextVersion(listingId: string): Promise<number> {
  const [r] = await getOrm()
    .select({ v: sql<number>`coalesce(max(${cmaReports.version}), 0)::int` })
    .from(cmaReports)
    .where(eq(cmaReports.listingId, listingId));
  return (r?.v ?? 0) + 1;
}

/** The previous published version becomes "superseded" (kept for history). */
export async function supersedePublished(listingId: string, exceptId: string, type: ReportType = "seller"): Promise<void> {
  await getOrm()
    .update(cmaReports)
    .set({ status: "superseded", updatedAt: new Date() })
    .where(and(eq(cmaReports.listingId, listingId), eq(cmaReports.status, "published"), ne(cmaReports.id, exceptId), ofType(type)));
}

/** Published reports on live listings (weekly refresh), skipping listings that already have an open report. */
export async function publishedOnLiveListings(): Promise<CmaReportRow[]> {
  const open = getOrm().select({ id: cmaReports.listingId }).from(cmaReports).where(inArray(cmaReports.status, OPEN_STATUSES));
  return getOrm()
    .select({ r: cmaReports })
    .from(cmaReports)
    .innerJoin(listings, eq(listings.id, cmaReports.listingId))
    .where(and(eq(cmaReports.status, "published"), ofType("seller"), inArray(listings.status, ["Coming soon", "Active"]), notInArray(cmaReports.listingId, open)))
    .then(rows => rows.map(x => x.r));
}

/** Reports stuck collecting for longer than `minutes` (a worker that died mid-job). */
export async function staleActive(minutes: number): Promise<CmaReportRow[]> {
  return getOrm()
    .select()
    .from(cmaReports)
    .where(and(inArray(cmaReports.status, ["collecting", "normalizing", "analyzing"]), lt(cmaReports.updatedAt, new Date(Date.now() - minutes * 60_000))));
}

/** Old queue gaps: a report can be left queued after its previous job finishes. */
export async function failOrphanedQueuedReports(minutes: number, kinds: string[]) {
  return getOrm().update(cmaReports)
    .set({ status: "failed", progressNote: "Collection stopped", errorMessage: "The collection job did not start. Retry to queue it again.", updatedAt: new Date() })
    .where(and(
      eq(cmaReports.status, "queued"),
      lt(cmaReports.updatedAt, new Date(Date.now() - minutes * 60_000)),
      sql`not exists (${getOrm().select({ id: jobs.id }).from(jobs).where(and(
        inArray(jobs.kind, kinds),
        inArray(jobs.status, ["queued", "running"]),
        sql`${jobs.payload}->>'reportId' = ${cmaReports.id}`,
      ))})`,
    ))
    .returning({ id: cmaReports.id });
}

// ---------- Comparables ----------

export async function listComps(reportId: string, db: Pick<ReturnType<typeof getOrm>, "select"> = getOrm()): Promise<CmaComparableRow[]> {
  return db.select().from(cmaComparables).where(visibleComparables(reportId)).orderBy(cmaComparables.createdAt);
}

export async function findComp(reportId: string, compId: string): Promise<CmaComparableRow | undefined> {
  const [row] = await getOrm()
    .select()
    .from(cmaComparables)
    .where(and(visibleComparables(reportId), eq(cmaComparables.id, compId)))
    .limit(1);
  return row;
}

/** Inserts comparables; a property already on the report (same dedupe key) is skipped. Returns the inserted rows. */
export async function insertComps(values: Omit<NewCmaComparableRow, "id">[]): Promise<CmaComparableRow[]> {
  if (!values.length) return [];
  return getOrm().transaction(async tx => {
    const realRows = values.filter(v => !v.isFixture);
    if (realRows.length) {
      const reportIds = [...new Set(realRows.map(v => v.reportId))];
      for (const reportId of reportIds) {
        const keys = realRows.filter(v => v.reportId === reportId).map(v => v.dedupeKey);
        await tx.delete(cmaComparables).where(and(
          eq(cmaComparables.reportId, reportId),
          eq(cmaComparables.isFixture, true),
          inArray(cmaComparables.dedupeKey, keys),
        ));
      }
    }
    return tx.insert(cmaComparables)
      .values(values.map(v => ({ id: newId(), ...v })))
      .onConflictDoNothing({ target: [cmaComparables.reportId, cmaComparables.dedupeKey] })
      .returning();
  });
}

export async function updateComp(compId: string, patch: Partial<Omit<NewCmaComparableRow, "id" | "reportId" | "createdAt">>, db: Pick<ReturnType<typeof getOrm>, "update"> = getOrm()): Promise<CmaComparableRow | undefined> {
  const [row] = await db
    .update(cmaComparables)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(cmaComparables.id, compId))
    .returning();
  return row;
}

export async function setSelection(reportId: string, selectedIds: string[]): Promise<void> {
  await getOrm().transaction(async tx => {
    const now = new Date();
    await tx.update(cmaComparables).set({ selected: false, updatedAt: now }).where(eq(cmaComparables.reportId, reportId));
    if (selectedIds.length) {
      await tx
        .update(cmaComparables)
        .set({ selected: true, updatedAt: now })
        .where(and(eq(cmaComparables.reportId, reportId), inArray(cmaComparables.id, selectedIds)));
    }
  });
}

export async function deleteComp(compId: string): Promise<void> {
  await getOrm().delete(cmaComparables).where(eq(cmaComparables.id, compId));
}

/** Removes the collected (non-manual) comparables before a re-collection. Manual ones stay. */
export async function deleteCollectedComps(reportId: string): Promise<void> {
  await getOrm()
    .delete(cmaComparables)
    .where(and(eq(cmaComparables.reportId, reportId), eq(cmaComparables.manual, false)));
}

// ---------- Logs ----------

export async function insertLog(values: Omit<typeof cmaLogs.$inferInsert, "id">): Promise<void> {
  await getOrm()
    .insert(cmaLogs)
    .values({ id: newId(), ...values });
}

export async function listLogs(reportId: string, limit = 100): Promise<CmaLogRow[]> {
  return getOrm().select().from(cmaLogs).where(eq(cmaLogs.reportId, reportId)).orderBy(desc(cmaLogs.createdAt)).limit(limit);
}

// ---------- Market snapshots ----------

export async function insertSnapshot(values: Omit<typeof cmaMarketSnapshots.$inferInsert, "id">): Promise<void> {
  await getOrm()
    .insert(cmaMarketSnapshots)
    .values({ id: newId(), ...values });
}

export async function listSnapshots(listingId: string, limit = 52): Promise<CmaMarketSnapshotRow[]> {
  return getOrm().select().from(cmaMarketSnapshots).where(eq(cmaMarketSnapshots.listingId, listingId)).orderBy(desc(cmaMarketSnapshots.createdAt)).limit(limit);
}

export async function snapshotForReport(reportId: string): Promise<CmaMarketSnapshotRow | undefined> {
  const [row] = await getOrm().select().from(cmaMarketSnapshots).where(eq(cmaMarketSnapshots.reportId, reportId)).orderBy(desc(cmaMarketSnapshots.createdAt)).limit(1);
  return row;
}

// ---------- Sharing (view-only access for other agents) ----------

/** Most agents one listing's CMA can be shared with. */
export const SHARE_MAX = 10;

export function listShares(listingId: string): Promise<CmaShareRow[]> {
  return getOrm().select().from(cmaShares).where(eq(cmaShares.listingId, listingId)).orderBy(cmaShares.createdAt);
}

export async function findShare(listingId: string, email: string): Promise<CmaShareRow | undefined> {
  const [row] = await getOrm().select().from(cmaShares).where(and(eq(cmaShares.listingId, listingId), eq(cmaShares.email, email.toLowerCase()))).limit(1);
  return row;
}

/** Adds a viewer; false when they already had access. */
export async function insertShare(values: Omit<CmaShareRow, "id" | "createdAt">): Promise<boolean> {
  const rows = await getOrm().insert(cmaShares).values({ id: newId(), ...values }).onConflictDoNothing().returning({ id: cmaShares.id });
  return rows.length > 0;
}

export async function deleteShare(listingId: string, email: string): Promise<boolean> {
  const rows = await getOrm().delete(cmaShares).where(and(eq(cmaShares.listingId, listingId), eq(cmaShares.email, email.toLowerCase()))).returning({ id: cmaShares.id });
  return rows.length > 0;
}

/** Listings whose CMA was shared with this email, newest share first, with the listing's address and agent. */
export function sharesFor(email: string) {
  return getOrm()
    .select({ share: cmaShares, address: listings.address, agentName: listings.agentName, agentEmail: listings.agentEmail })
    .from(cmaShares)
    .innerJoin(listings, eq(listings.id, cmaShares.listingId))
    .where(eq(cmaShares.email, email.toLowerCase()))
    .orderBy(desc(cmaShares.createdAt));
}

// ---------- Seller's private report link (/report/<token>) ----------

export async function findReportLink(listingId: string): Promise<CmaReportLinkRow | undefined> {
  const [row] = await getOrm().select().from(cmaReportLinks).where(eq(cmaReportLinks.listingId, listingId)).limit(1);
  return row;
}

export async function findReportLinkByToken(token: string): Promise<CmaReportLinkRow | undefined> {
  const [row] = await getOrm().select().from(cmaReportLinks).where(eq(cmaReportLinks.token, token)).limit(1);
  return row;
}

/** Makes the listing's link once; a second call (or a race) returns the existing one. */
export async function ensureReportLink(listingId: string, token: string, createdByEmail: string): Promise<CmaReportLinkRow> {
  await getOrm().insert(cmaReportLinks).values({ id: newId(), listingId, token, createdByEmail }).onConflictDoNothing();
  return (await findReportLink(listingId))!;
}

/** Counts an open, at most once per 10 minutes per link (a refresh loop can't inflate it). */
export async function countReportOpen(token: string): Promise<void> {
  await getOrm()
    .update(cmaReportLinks)
    .set({ opens: sql`${cmaReportLinks.opens} + 1`, lastOpenedAt: new Date(), firstOpenedAt: sql`coalesce(${cmaReportLinks.firstOpenedAt}, now())` })
    .where(and(eq(cmaReportLinks.token, token), sql`(${cmaReportLinks.lastOpenedAt} is null or ${cmaReportLinks.lastOpenedAt} < now() - interval '10 minutes')`));
}
