// Past clients of the day + the buyers each agent has in Lofty (was Convex dailyClientSnapshots / dailyClientTouches).
// Filled every morning by the "daily-clients" cron. Lofty is only read; "Done" is kept here.
import { date, integer, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import type { ClientSnapshot, PastPick } from "./daily-client.defs.js";

export const dailyClientSnapshots = pgTable("daily_client_snapshots", {
  agentEmail: text().primaryKey(), // lower-case
  agentName: text().notNull(),
  loftyUserId: integer(),
  day: date({ mode: "string" }), // the Chicago day `data` and `picks` were built for
  data: jsonb().$type<ClientSnapshot>(),
  picks: jsonb().$type<PastPick[]>(), // today's 3, fixed for the day
  updatedAt: timestamp({ withTimezone: true }), // last success
  attemptedAt: timestamp({ withTimezone: true }),
  error: text(), // the last try failed; the last good data is kept
}).enableRLS();

export const dailyClientTouches = pgTable(
  "daily_client_touches",
  {
    agentEmail: text().notNull(),
    leadId: text().notNull(),
    lastShownAt: timestamp({ withTimezone: true }),
    lastDoneAt: timestamp({ withTimezone: true }),
    lastDoneDay: date({ mode: "string" }),
  },
  t => [primaryKey({ columns: [t.agentEmail, t.leadId] })],
).enableRLS();

export type DailyClientSnapshotRow = typeof dailyClientSnapshots.$inferSelect;
