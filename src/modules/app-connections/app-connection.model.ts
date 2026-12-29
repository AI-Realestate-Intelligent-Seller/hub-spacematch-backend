// Each person's own OAuth connection to an outside app (Settings › App connections): Canva, Zenlist and Giraffe360.
// One row per person and app; tokens are sealed (utils/secret-box.ts) and never sent to the browser.
import { boolean, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "../users/user.model.js";

export type AppConnectionProvider = "canva" | "zenlist" | "giraffe360";

// Named oauth_app_connections: an early test copy of this feature left an "app_connections" table on the preview database.
export const appConnections = pgTable(
  "oauth_app_connections",
  {
    id: text().primaryKey(),
    provider: text().$type<AppConnectionProvider>().notNull(),
    userId: text().notNull().references(() => users.id, { onDelete: "cascade" }),
    email: text().notNull(), // the person's Hub email (lowercase), for logs
    accessToken: text().notNull(), // sealed
    refreshToken: text(), // sealed; some apps send none
    expiresAt: timestamp({ withTimezone: true }), // null = the app gave no expiry
    scope: text().notNull().default(""),
    accountId: text(), // the person's id in that app, when it says
    accountLabel: text().notNull(), // "Jane Doe · jane@x.com"
    needsReconnect: boolean().notNull().default(false), // the app refused the tokens: connect again
    lastError: text(),
    lastErrorAt: timestamp({ withTimezone: true }),
    connectedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  t => [uniqueIndex("oauth_app_connections_provider_user_idx").on(t.provider, t.userId)],
).enableRLS();

export type AppConnection = typeof appConnections.$inferSelect;
