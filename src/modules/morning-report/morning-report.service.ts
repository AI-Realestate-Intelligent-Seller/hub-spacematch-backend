// Morning report: built ~7:30am Chicago by the "morning-report" cron from what the Hub already stores,
// saved once per Chicago day (morning_reports), then DM'd to every active admin/ops user in Slack.
// Re-running the same day rebuilds the report but never DMs someone twice.
import { and, desc, eq, gte, inArray, ne } from "drizzle-orm";
import { getOrm } from "../../db/client.js";
import { hubLink } from "../../integrations/email/layout.js";
import { newId } from "../../utils/id.js";
import { logger } from "../../utils/logger.js";
import { deskLeads } from "../desk/desk.model.js";
import { listingEvents, listings } from "../listings/listing.model.js";
import { liveListingDigest } from "../listings/listing.service.js";
import { trackedLeads } from "../new-leads/new-leads.model.js";
import { dmByEmail } from "../slack/slack.client.js";
import { listStaffEmails } from "../users/user.service.js";
import { buildReport, type ReportInput } from "./morning-report.build.js";
import { listingChanges, type MorningReportRow, morningReports } from "./morning-report.model.js";
import { deliverSlack, slackMessage } from "./morning-report.slack.js";

const DAY = 86_400_000;
const ACTIVITY_KINDS = ["showing", "cancelled", "feedback", "offer"];

export async function loadInput(now: number): Promise<ReportInput> {
  const db = getOrm();
  const since = new Date(now - DAY);
  const [tl, dl, ls, ch, ev, digest] = await Promise.all([
    db.select().from(trackedLeads).where(gte(trackedLeads.createdAt, since)),
    db.select().from(deskLeads).where(gte(deskLeads.createdAt, since)),
    db.select().from(listings).where(gte(listings.createdAt, since)),
    db
      .select({ c: listingChanges, address: listings.address, agentName: listings.agentName })
      .from(listingChanges)
      .innerJoin(listings, eq(listings.id, listingChanges.listingId))
      .where(gte(listingChanges.createdAt, since)),
    db
      .select({ e: listingEvents, address: listings.address })
      .from(listingEvents)
      .innerJoin(listings, eq(listings.id, listingEvents.listingId))
      .where(and(gte(listingEvents.createdAt, since), inArray(listingEvents.kind, ACTIVITY_KINDS), ne(listingEvents.status, "hidden"))),
    liveListingDigest(),
  ]);
  return {
    now,
    windowStart: since.getTime(),
    trackedLeads: tl.map(l => ({
      id: l.id, name: l.name, source: l.source, agentName: l.agentName, createdAt: l.createdAt.getTime(), stage: l.stage,
      phone: l.phone, cannotText: l.cannotText, comms: l.comms, handled: l.handled,
    })),
    deskLeads: dl.map(l => ({
      id: l.id, name: l.data.name, source: l.data.source, leadType: l.data.leadType, agentName: l.data.agentName, stage: l.stage, createdAt: l.createdAt.getTime(),
    })),
    listings: ls.map(l => ({ id: l.id, address: l.address, agentName: l.agentName, priceCents: l.priceCents, status: l.status, createdAt: l.createdAt.getTime() })),
    changes: ch.map(({ c, address, agentName }) => ({
      listingId: c.listingId, address, agentName, field: c.field, oldValue: c.oldValue, newValue: c.newValue, source: c.source, at: c.createdAt.getTime(),
    })),
    events: ev.map(({ e, address }) => ({ listingId: e.listingId, address, kind: e.kind, title: e.title, at: e.createdAt.getTime() })),
    missingNumbers: digest.filter(d => !d.hasThisWeek).map(d => ({ id: d.id, address: d.address, agentName: d.agentName })),
  };
}

/** Builds and saves today's report (replacing an earlier build of the same day; Slack states are kept). */
export async function generate(now = Date.now()): Promise<MorningReportRow> {
  const report = buildReport(await loadInput(now));
  const values = { reportDate: report.date, windowStart: new Date(report.windowStart), windowEnd: new Date(report.windowEnd), data: report, counts: report.counts };
  const [row] = await getOrm()
    .insert(morningReports)
    .values({ id: newId(), ...values })
    .onConflictDoUpdate({ target: morningReports.reportDate, set: values })
    .returning();
  return row!;
}

/** The cron: build, then DM admins/ops who haven't had today's report yet. */
export async function run() {
  const row = await generate();
  const msg = slackMessage(row.data, hubLink(`/morning-reports/${row.reportDate}`));
  const slack = await deliverSlack(row, await listStaffEmails(), email => dmByEmail(email, msg.text, msg.blocks));
  await getOrm().update(morningReports).set({ slack }).where(eq(morningReports.id, row.id));
  const notSent = Object.entries(slack).filter(([, d]) => d.state !== "sent");
  if (notSent.length) logger.warn("morning-report: some admins didn't get the Slack DM", { notSent });
  return { date: row.reportDate, counts: row.counts, slack };
}

// ── Reads for the staff API ──
export async function list(limit: number) {
  const rows = await getOrm()
    .select({ date: morningReports.reportDate, counts: morningReports.counts, createdAt: morningReports.createdAt })
    .from(morningReports)
    .orderBy(desc(morningReports.reportDate))
    .limit(limit);
  return { rows };
}

export async function latest() {
  const [row] = await getOrm().select({ data: morningReports.data }).from(morningReports).orderBy(desc(morningReports.reportDate)).limit(1);
  return { report: row?.data ?? null };
}

export async function byDate(date: string) {
  const [row] = await getOrm().select({ data: morningReports.data }).from(morningReports).where(eq(morningReports.reportDate, date)).limit(1);
  return row?.data ?? null;
}
