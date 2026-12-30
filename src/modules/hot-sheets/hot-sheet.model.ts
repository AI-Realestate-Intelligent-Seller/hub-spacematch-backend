// The daily hot sheet: one row per day for the whole team (was Convex hotSheets). Kept 30 days.
import { date, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import type { HotRow } from "./hot-sheet.defs.js";

export const hotSheets = pgTable("hot_sheets", {
  day: date({ mode: "string" }).primaryKey(), // the Chicago day it was pulled; it covers the day before
  windowStart: timestamp({ withTimezone: true }).notNull(),
  windowEnd: timestamp({ withTimezone: true }).notNull(),
  zips: text().array().notNull().default([]), // ZIPs covered (the named areas always are)
  rows: jsonb().$type<HotRow[]>().notNull(),
  pulledAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}).enableRLS();

export type HotSheet = typeof hotSheets.$inferSelect;
