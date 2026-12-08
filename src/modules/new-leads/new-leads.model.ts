// New Leads tracker (was Convex trackedLeads): every new Lofty lead of the last 14 days, its texts and
// calls (from Lofty, read-only) plus what the team did in the Hub (logged calls, handled, history).
import { bigint, boolean, index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import type { Comm } from "./new-leads.rules.js";

export type HistoryItem = { at: number; by: string; text: string };

export const trackedLeads = pgTable("tracked_leads", {
  id: text().primaryKey(),
  loftyLeadId: text().notNull().unique(),
  name: text().notNull(),
  phone: text(),
  email: text(),
  source: text().notNull(),
  kind: text().notNull(), // new-leads.rules Kind
  leadTypes: jsonb().$type<number[]>().notNull(),
  stage: text().notNull(),
  agentName: text(), // Lofty owner
  street: text(),
  tags: jsonb().$type<string[]>().notNull(),
  cannotText: boolean().notNull().default(false),
  createdAt: timestamp({ withTimezone: true }).notNull(), // when the lead came into Lofty
  comms: jsonb().$type<Comm[]>().notNull(), // Lofty-side + hub_* entries, oldest first
  textCount: integer().notNull().default(0), // Lofty comm events seen (refetch text bodies when it changes); -1 = incomplete
  handled: text(), // done | not_lead
  handledBy: text(),
  history: jsonb().$type<HistoryItem[]>().notNull(),
  alertedReplyAt: bigint({ mode: "number" }), // last reply (ms) already alerted on
  cmaRequestId: text(), // CMA started for this lead (Order CMA button or a "what's it worth" reply)
  cmaAuto: text(), // why an automatic CMA didn't start: no_address | daily_cap
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, t => [index("tracked_leads_created_idx").on(t.createdAt)]).enableRLS();

export type TrackedLeadRow = typeof trackedLeads.$inferSelect;
