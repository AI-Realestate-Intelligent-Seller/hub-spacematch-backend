// Morning report tables: a log of listing field changes (price, status, live date, MLS #) and one saved
// report per Chicago day, shown on staff Home, /morning-reports and sent to admins/ops in Slack.
import { date, index, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { listings } from "../listings/listing.model.js";
import type { ChangeField, MorningReport, ReportCounts, SlackDelivery } from "./morning-report.types.js";

export const listingChanges = pgTable(
  "listing_changes",
  {
    id: text().primaryKey(),
    listingId: text()
      .notNull()
      .references(() => listings.id, { onDelete: "cascade" }),
    field: text().$type<ChangeField>().notNull(),
    oldValue: text(),
    newValue: text(),
    source: text().notNull(), // agent | zillow
    byEmail: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  t => [index("listing_changes_created_idx").on(t.createdAt)],
).enableRLS();

export const morningReports = pgTable("morning_reports", {
  id: text().primaryKey(),
  reportDate: date({ mode: "string" }).notNull().unique(), // Chicago YYYY-MM-DD
  windowStart: timestamp({ withTimezone: true }).notNull(),
  windowEnd: timestamp({ withTimezone: true }).notNull(),
  data: jsonb().$type<MorningReport>().notNull(),
  counts: jsonb().$type<ReportCounts>().notNull(),
  slack: jsonb().$type<Record<string, SlackDelivery>>().notNull().default({}), // by email
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
}).enableRLS();

export type MorningReportRow = typeof morningReports.$inferSelect;
