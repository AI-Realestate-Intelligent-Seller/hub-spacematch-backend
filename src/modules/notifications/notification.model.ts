// Which kinds of phone notifications each person turned off (Settings → Notifications). Everything is
// on by default; a row only exists once someone mutes a kind or turns a device on. The devices themselves are
// push_subscriptions (announcements module).
import { jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const notificationPrefs = pgTable("notification_prefs", {
  userEmail: text().primaryKey(), // lower-case
  muted: jsonb().$type<string[]>().notNull().default([]), // category ids (notification.service CATEGORIES)
  lastEnabledAt: timestamp({ withTimezone: true }), // last time they turned a device on; kept after they turn it off
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
}).enableRLS();
