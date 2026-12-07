// Home "Today" from Lofty, one row per agent (was Convex loftyToday). Filled by the 3x/day cron and the
// agent's refresh button; read by the Home page.
import { boolean, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import type { TodayData } from "./today.lofty.js";

export const loftyToday = pgTable("lofty_today", {
  agentEmail: text().primaryKey(), // lower-case
  agentName: text().notNull(),
  loftyUserId: integer(), // Lofty member id, remembered after the first match
  data: jsonb().$type<TodayData>(),
  updatedAt: timestamp({ withTimezone: true }), // when `data` was last built
  refreshing: boolean().notNull().default(false),
  requestedAt: timestamp({ withTimezone: true }),
  error: text(), // shown above the last good data
  remindedMorning: text(), // Chicago date (YYYY-MM-DD) the morning follow-up reminder went out
  remindedAfternoon: text(), // same, for the late-afternoon nudge
}).enableRLS();

export type LoftyTodayRow = typeof loftyToday.$inferSelect;
