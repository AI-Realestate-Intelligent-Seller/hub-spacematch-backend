// Growth Score per agent (was Convex growthPresence): what the agent entered (niche, handles, links,
// Zillow count), what the last check found (signals) and the score. Google Business Profile team state
// (profiles team@ can see, pending invites) lives in app_settings under "growth:gbp".
import { boolean, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import type { ProfileKey, Score, Signals } from "./growth-score.defs.js";

export const growthPresence = pgTable("growth_presence", {
  email: text().primaryKey(), // lower-case
  name: text().notNull(),
  niche: text(),
  instagram: text(), // handle without @
  youtube: text(), // @handle or channel id
  links: jsonb().$type<Partial<Record<ProfileKey, string>>>(),
  zillowReviews: integer(),
  zillowVerified: boolean().notNull().default(false),
  gbpLocation: text(), // "locations/…" once matched
  gbpTitle: text(),
  gbpReviewUri: text(),
  gbpClickedAt: timestamp({ withTimezone: true }), // agent said "I added team@ as Manager"
  signals: jsonb().$type<Signals>(),
  score: jsonb().$type<Score>(),
  total: integer(),
  history: jsonb().$type<{ month: string; total: number }[]>().notNull().default([]),
  checkedAt: timestamp({ withTimezone: true }),
  checking: boolean().notNull().default(false),
  requestedAt: timestamp({ withTimezone: true }),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}).enableRLS();

export type GrowthPresenceRow = typeof growthPresence.$inferSelect;
