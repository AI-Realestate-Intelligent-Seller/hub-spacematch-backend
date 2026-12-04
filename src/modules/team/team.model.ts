// Adoption scoreboard page visits (was Convex hubActivity): one row per person, Chicago day and Hub area.
import { integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

export const hubActivity = pgTable("hub_activity", {
  email: text().notNull(), // lower-case
  day: text().notNull(), // YYYY-MM-DD, Chicago
  area: text().notNull(), // see ADOPTION_AREAS
  count: integer().notNull().default(1),
  firstAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  lastAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.email, t.day, t.area] })]).enableRLS();
