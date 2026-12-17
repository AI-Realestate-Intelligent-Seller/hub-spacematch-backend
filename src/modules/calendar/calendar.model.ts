// Google Calendar connections: one per Hub user (their own Google account, scope calendar.events). The Hub copies
// their appointments and open houses into it, and Kohda reads it and adds events for them. Refresh tokens are
// encrypted (utils/secret-box).
import { boolean, index, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

export const calendarConnections = pgTable(
  "calendar_connections",
  {
    id: text().primaryKey(),
    userEmail: text().notNull(), // the Hub user (lowercase)
    googleEmail: text().notNull(), // the Google account they chose
    refreshToken: text().notNull(), // sealed
    scope: text().notNull(),
    /** Copy Hub appointments and open houses into the calendar. */
    syncHub: boolean().notNull().default(true),
    lastSyncAt: timestamp({ withTimezone: true }),
    lastError: text(),
    connectedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  t => [uniqueIndex("calendar_connections_user_idx").on(t.userEmail)],
).enableRLS();

/** A Hub item copied into someone's Google Calendar, so later changes update that same event. */
export const calendarSyncedEvents = pgTable(
  "calendar_synced_events",
  {
    id: text().primaryKey(),
    userEmail: text().notNull(),
    source: text().$type<"appointment" | "open_house">().notNull(),
    sourceId: text().notNull(),
    googleEventId: text().notNull(),
    fingerprint: text().notNull(), // what the event said when last written
    startsAt: timestamp({ withTimezone: true }).notNull(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  t => [
    uniqueIndex("calendar_synced_events_item_idx").on(t.userEmail, t.source, t.sourceId),
    index("calendar_synced_events_user_idx").on(t.userEmail),
  ],
).enableRLS();

export type CalendarConnection = typeof calendarConnections.$inferSelect;
export type CalendarSyncedEvent = typeof calendarSyncedEvents.$inferSelect;
