// Which kinds of phone notifications each person turned off (Settings → Notifications). Everything is
// on by default; a row only exists once someone mutes a kind. The devices themselves are
// push_subscriptions (announcements module).
import { jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const notificationPrefs = pgTable("notification_prefs", {
  userEmail: text().primaryKey(), // lower-case
  muted: jsonb().$type<string[]>().notNull().default([]), // category ids (notification.service CATEGORIES)
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
}).enableRLS();
