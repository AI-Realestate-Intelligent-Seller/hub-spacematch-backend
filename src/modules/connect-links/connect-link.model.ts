// One-time connect links: Kohda (in a Slack DM or the Hub chat) makes one for the person, and opening it starts that
// app's sign-in (Google) with no Hub sign-in in that browser. Single use, 15 minutes. Only the token's hash is kept.
import { pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

export const connectLinks = pgTable(
  "connect_links",
  {
    id: text().primaryKey(),
    tokenHash: text().notNull(),
    userId: text().notNull(),
    app: text().$type<"google-drive" | "google-calendar" | "google-mail">().notNull(),
    /** Gmail links are for one listing (the one the agent named); null for the other apps. */
    listingId: text(),
    /** Made from a Slack DM: the workspace (null = the hand-set one), so the "connected" note goes back there. */
    slackTeam: text(),
    fromSlack: text().$type<"dm">(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    usedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  t => [uniqueIndex("connect_links_token_idx").on(t.tokenHash)],
).enableRLS();

export type ConnectLink = typeof connectLinks.$inferSelect;
