// Turns what happened in the window into the saved Morning report. Pure: no database, no clock.
import { type Comm, nextStep } from "../new-leads/new-leads.rules.js";
import type { ChangeField, MorningReport, ReportLead } from "./morning-report.types.js";

export type { MorningReport } from "./morning-report.types.js";

export type ReportInput = {
  now: number;
  windowStart: number;
  trackedLeads: {
    id: string; name: string; source: string; agentName: string | null; createdAt: number; stage: string;
    phone: string | null; cannotText: boolean; comms: Comm[]; handled: string | null;
  }[];
  formLeads?: ReportLead[];
  deskLeads: { id: string; name: string; source: string; leadType: string; agentName?: string; stage: string; createdAt: number }[];
  listings: { id: string; address: string; agentName: string; priceCents: number | null; status: string; createdAt: number }[];
  changes: {
    listingId: string; address: string; agentName: string; field: ChangeField; oldValue: string | null; newValue: string | null;
    source: string; at: number;
  }[];
  events: { listingId: string; address: string; kind: string; title: string; at: number }[];
  missingNumbers: { id: string; address: string; agentName: string }[];
};

const chicagoFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" });
/** YYYY-MM-DD in Chicago. */
export const chicagoDate = (ms: number) => chicagoFmt.format(new Date(ms));

const DAY = 86_400_000;
const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", weekday: "short" });

/** The report's window: the 24 hours before the first build; a rebuild the same day keeps that window,
 *  so Home, the page and the Slack DM always describe the same hours. */
export function reportWindow(now: number, saved?: { start: number; end: number }) {
  return saved ?? { start: now - DAY, end: now };
}

const dollars = (cents: number | null) => (cents === null ? null : `$${Math.round(cents / 100).toLocaleString("en-US")}`);
const shown = (field: ChangeField, v: string | null) => (v === null ? null : field === "price" ? dollars(Number(v)) : v);
const newestFirst = <T extends { at: number }>(xs: T[]) => [...xs].sort((a, b) => b.at - a.at);

export function buildReport(input: ReportInput): MorningReport {
  const { now } = input;
  const lofty: ReportLead[] = input.trackedLeads.map(l => {
    const step = nextStep(l, now);
    return { id: l.id, origin: "lofty", name: l.name, source: l.source, agentName: l.agentName, at: l.createdAt, status: step.title, urgent: step.tone === "red" };
  });
  const desk: ReportLead[] = input.deskLeads.map(l => ({
    id: l.id, origin: "desk", name: l.name, source: l.source, agentName: l.agentName ?? null, at: l.createdAt, status: l.stage, urgent: l.stage === "to_vet",
  }));
  const newLeads = newestFirst([...lofty, ...desk, ...(input.formLeads ?? [])]);
  const newListings = newestFirst(
    input.listings.map(l => ({ id: l.id, address: l.address, agentName: l.agentName, price: dollars(l.priceCents), status: l.status, at: l.createdAt })),
  );
  const listingChanges = newestFirst(
    input.changes.map(c => ({
      listingId: c.listingId, address: c.address, agentName: c.agentName, field: c.field,
      from: shown(c.field, c.oldValue), to: shown(c.field, c.newValue), source: c.source, at: c.at,
    })),
  );
  const activity = newestFirst(input.events.map(e => ({ ...e })));
  const needsAttention: MorningReport["needsAttention"] = [
    ...newLeads.filter(l => l.urgent).map(l => ({ kind: "lead" as const, id: l.id, label: l.name, reason: l.status })),
    // Monday: the week's numbers aren't due yet, so every live listing would be listed.
    ...(weekday.format(new Date(now)) === "Mon" ? [] : input.missingNumbers).map(l => ({ kind: "listing" as const, id: l.id, label: l.address, reason: "No numbers this week" })),
  ];
  return {
    date: chicagoDate(now),
    windowStart: input.windowStart,
    windowEnd: now,
    counts: {
      newLeads: newLeads.length, newListings: newListings.length, listingChanges: listingChanges.length,
      activity: activity.length, needsAttention: needsAttention.length,
    },
    newLeads, newListings, listingChanges, activity, needsAttention,
  };
}
