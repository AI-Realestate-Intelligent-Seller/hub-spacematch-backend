// "Why SpaceMatch" links (was convex/schema.ts whyLinks): an agent sends a prospect a tracked link to their
// pitch page /m/<agent-slug>?k=<token>, and watches it live (opened, which section, what they tapped).
import { index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const whyLinks = pgTable("why_links", {
  token: text().primaryKey(),
  agentSlug: text().notNull(),
  agentEmail: text().notNull(), // lower-case; whose page it is
  createdByEmail: text().notNull(), // who made it (staff may send as an agent)
  prospectName: text().notNull(),
  path: text().$type<"sell" | "buy" | "both">().notNull(),
  chosenPath: text().$type<"sell" | "buy" | "both">(), // what the prospect picked on the page
  channel: text().notNull(), // text | email | copy | qr | present
  opens: integer().notNull().default(0),
  firstOpenedAt: timestamp({ withTimezone: true }),
  lastSeenAt: timestamp({ withTimezone: true }),
  section: text(), // the section they're on now
  sections: jsonb().$type<string[]>().notNull().default([]),
  actions: jsonb().$type<string[]>().notNull().default([]),
  requestedAt: timestamp({ withTimezone: true }), // asked for a plan
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, t => [index("why_links_agent_created_idx").on(t.agentEmail, t.createdAt)]).enableRLS();

export type WhyLink = typeof whyLinks.$inferSelect;
