// Morning report: built ~7:30am Chicago by the "morning-report" cron from what the Hub already stores,
// saved once per Chicago day (morning_reports), then DM'd to active Hub members in Slack.
// Re-running the same day rebuilds the report but never DMs someone twice.
import { and, desc, eq, gte, inArray, lt, ne, sql } from "drizzle-orm";
import { getOrm } from "../../db/client.js";
import { hubLink } from "../../integrations/email/layout.js";
import { newId } from "../../utils/id.js";
import { logger } from "../../utils/logger.js";
import { formTitleOf } from "../forms/form-catalog.js";
import { formSubmissions as forms } from "../forms/form.model.js";
import { insights } from "./morning-report.insights.js";
import { deskLeads } from "../desk/desk.model.js";
import { listingEvents, listings } from "../listings/listing.model.js";
import { liveListingDigest } from "../listings/listing.service.js";
import { trackedLeads } from "../new-leads/new-leads.model.js";
import { users } from "../users/user.model.js";
import { audience, personalReport, type Member, type OwnedInput } from "./morning-report.audience.js";
import { reportingSender } from "./morning-report.sender.js";
import { buildReport, chicagoDate, reportWindow } from "./morning-report.build.js";
import { listingChanges, type MorningReportRow, morningReports } from "./morning-report.model.js";
import { deliverSlack, slackMessage } from "./morning-report.slack.js";
import type { SlackDelivery } from "./morning-report.types.js";

const ACTIVITY_KINDS = ["showing", "cancelled", "feedback", "offer"];

export async function loadInput(window: { start: number; end: number }): Promise<OwnedInput> {
  const db = getOrm();
  const since = new Date(window.start);
  const until = new Date(window.end);
  const [tl, dl, ls, ch, ev, digest, submissions] = await Promise.all([
    db.select().from(trackedLeads).where(and(gte(trackedLeads.createdAt, since), lt(trackedLeads.createdAt, until))),
    db.select().from(deskLeads).where(and(gte(deskLeads.createdAt, since), lt(deskLeads.createdAt, until))),
    db.select().from(listings).where(and(gte(listings.createdAt, since), lt(listings.createdAt, until))),
    db
      .select({ c: listingChanges, agentEmail: listings.agentEmail, address: listings.address, agentName: listings.agentName })
      .from(listingChanges)
      .innerJoin(listings, eq(listings.id, listingChanges.listingId))
      .where(and(gte(listingChanges.createdAt, since), lt(listingChanges.createdAt, until))),
    db
      .select({ e: listingEvents, agentEmail: listings.agentEmail, address: listings.address })
      .from(listingEvents)
      .innerJoin(listings, eq(listings.id, listingEvents.listingId))
      .where(and(gte(listingEvents.createdAt, since), lt(listingEvents.createdAt, until), inArray(listingEvents.kind, ACTIVITY_KINDS), ne(listingEvents.status, "hidden"))),
    liveListingDigest(),
    db.select({ id: forms.id, agentEmail: forms.agentEmail, name: forms.contactName, formId: forms.formId, agentName: forms.agentName,
      createdAt: forms.createdAt, status: forms.status }).from(forms)
      .where(and(eq(forms.isLead, true), gte(forms.createdAt, since), lt(forms.createdAt, until))),
  ]);
  const listingOwners = new Map(ls.map(l => [l.id, l.agentEmail]));
  for (const { c, agentEmail } of ch) listingOwners.set(c.listingId, agentEmail);
  for (const { e, agentEmail } of ev) listingOwners.set(e.listingId, agentEmail);
  for (const l of digest) listingOwners.set(l.id, l.agentEmail);
  return {
    owners: { listings: listingOwners, forms: new Map(submissions.map(l => [l.id, l.agentEmail])), desk: new Map(dl.map(l => [l.id, l.agentEmail])) },
    now: window.end,
    windowStart: window.start,
    formLeads: submissions.map(l => ({
      id: l.id, name: l.name, origin: "form", source: formTitleOf(l.formId), agentName: l.agentName,
      at: l.createdAt.getTime(), status: l.status, urgent: l.status === "new",
    })),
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

/** Builds and saves today's report. A rebuild the same day keeps the first build's window (so it still
 *  matches the Slack DM) and keeps the Slack states. */
async function buildAndSave(now: number) {
  const [saved] = await getOrm()
    .select({ start: morningReports.windowStart, end: morningReports.windowEnd })
    .from(morningReports)
    .where(eq(morningReports.reportDate, chicagoDate(now)))
    .limit(1);
  const window = reportWindow(now, saved ? { start: saved.start.getTime(), end: saved.end.getTime() } : undefined);
  const input = await loadInput(window);
  const report = buildReport(input);
  const values = { reportDate: report.date, windowStart: new Date(report.windowStart), windowEnd: new Date(report.windowEnd), data: report, counts: report.counts };
  const [row] = await getOrm()
    .insert(morningReports)
    .values({ id: newId(), ...values })
    .onConflictDoUpdate({ target: morningReports.reportDate, set: values })
    .returning();
  return { row: row!, input };
}

export async function generate(now = Date.now()): Promise<MorningReportRow> {
  return (await buildAndSave(now)).row;
}

export function reportRoster() {
  return getOrm().select({ id: users.id, email: users.email, name: users.name, role: users.role, status: users.status,
    brokerId: users.brokerId, brokerStatus: users.brokerStatus }).from(users);
}

export function memberMessage(input: OwnedInput, member: Member, roster: Member[]) {
  const report = personalReport(input, member, roster);
  const broker = member.role === "broker";
  const agent = member.role === "agent";
  const path = broker ? "/broker" : agent ? "/" : `/morning-reports/${report.date}`;
  return slackMessage(report, hubLink(path), broker ? "Open brokerage" : agent ? "Open Hub" : "Open full report");
}

/** A scheduled run claims each recipient once per Chicago report day. */
export async function run() {
  const { row, input } = await buildAndSave(Date.now());
  const roster = await reportRoster();
  const recipients = new Map(audience(roster).map(m => [m.email, m]));
  const sender = await reportingSender();
  const db = getOrm();
  const put = (email: string, d: SlackDelivery) => sql`${morningReports.slack} || jsonb_build_object(${email}::text, ${JSON.stringify(d)}::jsonb)`;
  const slack = await deliverSlack([...recipients.keys()], {
    claim: async email => {
      const claimed = await db
        .update(morningReports)
        .set({ slack: put(email, { state: "sending", at: new Date().toISOString() }) })
        .where(and(eq(morningReports.id, row.id), sql`coalesce(${morningReports.slack} -> ${email}::text ->> 'state', 'failed') = 'failed'`))
        .returning({ id: morningReports.id });
      return claimed.length > 0;
    },
    send: async email => {
      const msg = memberMessage(input, recipients.get(email)!, roster);
      return sender.send(email, msg.text, msg.blocks);
    },
    record: async (email, d) => {
      await db.update(morningReports).set({ slack: put(email, d) }).where(eq(morningReports.id, row.id));
    },
  });
  const notSent = Object.entries(slack).filter(([, d]) => d.state !== "sent");
  if (notSent.length) logger.warn("morning-report: some members didn't get the Slack DM", { notSent });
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

export async function byDate(date: string, email: string) {
  const [row] = await getOrm().select({ data: morningReports.data, slack: morningReports.slack }).from(morningReports).where(eq(morningReports.reportDate, date)).limit(1);
  if (!row) return null;
  const delivery = row.slack[email.toLowerCase()];
  return { ...row.data, insights: insights(row.data), slackState: delivery?.state ?? "unrecorded" };
}
