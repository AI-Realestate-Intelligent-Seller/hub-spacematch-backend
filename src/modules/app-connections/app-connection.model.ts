// Each person's own OAuth connection to an outside app (Settings › App connections): Canva, Zenlist and Giraffe360.
// This table holds only what Settings shows (which account, since when, any problem): no tokens. The tokens are
// sealed (utils/secret-box.ts) and kept in Better Auth's accounts table (providerId "oauth-app:<app>"), the
// per-person OAuth token table that Kohda's database tool (kohda_admin, migration 0047) can't open.
// (Named connected_apps: earlier test copies left app_connections / oauth_app_connections tables on the preview database.)
import { boolean, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "../users/user.model.js";

export type AppConnectionProvider = "canva" | "zenlist" | "giraffe360";

export const appConnections = pgTable(
  "connected_apps",
  {
    id: text().primaryKey(),
    provider: text().$type<AppConnectionProvider>().notNull(),
    userId: text().notNull().references(() => users.id, { onDelete: "cascade" }),
    email: text().notNull(), // the person's Hub email (lowercase), for logs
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
  t => [uniqueIndex("connected_apps_provider_user_idx").on(t.provider, t.userId)],
).enableRLS();

export type AppConnection = typeof appConnections.$inferSelect;
