import type { UserRow } from "../users/user.model.js";
import { buildReport, type ReportInput } from "./morning-report.build.js";
import { can } from "../../shared/permissions.js";

export type Member = Pick<UserRow, "id" | "email" | "name" | "role" | "status" | "brokerId" | "brokerStatus">;
export type OwnedInput = ReportInput & {
  owners: { listings: Map<string, string>; forms: Map<string, string | null>; desk: Map<string, string | null> };
};

export function audience(roster: Member[]) {
  return roster.filter(m => m.status === "active" && m.role !== "guest");
}

// Filter before computing totals, action prompts or Slack fallback text. Never use
// a display name for forms, desk leads or listings, even for unassigned records.
export function personalReport(input: OwnedInput, member: Member, roster: Member[]) {
  if (!audience([member]).length) throw new Error("Ineligible report recipient.");
  if (can(member, "morning_report.view")) return buildReport(input);
  const broker = member.role === "broker";
  const emails = new Set([member.email]);
  if (broker) {
    for (const a of roster) {
      if (a.role === "agent" && a.status === "active" && a.brokerId === member.id && a.brokerStatus === "active") emails.add(a.email);
    }
  }
  const owns = (id: string) => emails.has(input.owners.listings.get(id) ?? "");
  // Only brokers have a team Lofty dashboard. Reject ambiguous matches across the full roster.
  const names = new Map<string, string>();
  if (broker) for (const a of roster) {
    const name = a.name.trim().toLowerCase();
    if (name) names.set(name, names.has(name) ? "" : a.email);
  }
  return buildReport({
    now: input.now, windowStart: input.windowStart,
    formLeads: input.formLeads?.filter(l => emails.has(input.owners.forms.get(l.id) ?? "")),
    deskLeads: input.deskLeads.filter(l => emails.has(input.owners.desk.get(l.id) ?? "")),
    trackedLeads: input.trackedLeads.filter(l => emails.has(names.get(l.agentName?.trim().toLowerCase() ?? "") ?? "")),
    listings: input.listings.filter(l => owns(l.id)),
    changes: input.changes.filter(c => owns(c.listingId)),
    events: input.events.filter(e => owns(e.listingId)),
    missingNumbers: input.missingNumbers.filter(l => owns(l.id)),
  });
}
