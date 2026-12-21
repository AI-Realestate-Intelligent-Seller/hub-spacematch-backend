// GitHub: each admin's own connection, made in Settings › App connections (OAuth App, `repo` scope: every repository
// that admin's GitHub account can reach). Meant for Kohda and the Coding desk to work in that admin's repositories;
// nothing uses it yet.
import { bigint, boolean, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "../users/user.model.js";

export const githubConnections = pgTable(
  "github_connections",
  {
    id: text().primaryKey(),
    userId: text().notNull().references(() => users.id, { onDelete: "cascade" }), // the admin (one connection each)
    email: text().notNull(), // the admin's Hub email (lowercase), for logs
    accessToken: text().notNull(), // sealed (utils/secret-box.ts)
    scope: text().notNull().default(""), // what GitHub granted, e.g. "read:org,repo"
    githubUserId: bigint({ mode: "number" }).notNull(),
    login: text().notNull(), // the GitHub account the token acts as
    name: text(),
    avatarUrl: text(),
    needsReconnect: boolean().notNull().default(false), // GitHub refused the token (revoked, or the account lost access)
    lastError: text(),
    connectedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  t => [uniqueIndex("github_connections_user_idx").on(t.userId)],
).enableRLS();

export type GithubConnection = typeof githubConnections.$inferSelect;
