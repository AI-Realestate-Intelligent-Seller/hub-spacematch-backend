import { index, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

export type Stage = "to_vet" | "booked" | "accepted" | "needs_agent" | "done" | "closed";
export type Hours = Record<string, [number, number] | null>;
/** One edited field in a history entry ("" = blank). */
export type FieldChange = { field: string; from: string; to: string };
export type LeadData = {
  source: string; leadType: string; name: string; details: Record<string, string>;
  phone?: string; email?: string; language?: string; rating?: string; notes?: string; rawText?: string;
  agentName?: string; apptStart?: number; apptMinutes?: number; apptKind?: string; apptLocation?: string;
  bookedByName?: string; bookedAt?: number; respondedAt?: number; declineReason?: string;
  outcome?: string; outcomeNote?: string; outcomeAt?: number; closeReason?: string;
  history: { at: number; by: string; text: string; changes?: FieldChange[] }[];
  loftyLeadId?: string; // set when sent from New Leads
  sourceRef?: string; // the email it came from (desk intake), so it's never added twice
  mergedRefs?: string[]; // later emails merged into this lead (same phone)
};
export const deskLeads = pgTable("desk_leads", {
  id: text().primaryKey(),
  stage: text().$type<Stage>().notNull(),
  agentEmail: text(),
  token: text(),
  createdBy: text().notNull(),
  createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  data: jsonb().$type<LeadData>().notNull(),
}, t => [index("desk_leads_agent_idx").on(t.agentEmail), uniqueIndex("desk_leads_token_idx").on(t.token)]).enableRLS();

export type Profile = { hours?: Hours; languages: string[]; areas: string; specialties: string[]; active: boolean };
export const deskAgents = pgTable("desk_agents", {
  email: text().primaryKey(),
  profile: jsonb().$type<Profile>().notNull(),
}).enableRLS();
