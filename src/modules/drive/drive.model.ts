// Google Drive connections for "Agent Videos". kind "owner": the one Google account whose Drive holds the
// "Agent Videos" folder (connected by an admin in Settings). kind "agent": an agent's own Google account, used only
// to pick videos from their Drive (optional). Refresh tokens are encrypted (utils/secret-box).
import { pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

export const driveConnections = pgTable(
  "drive_connections",
  {
    id: text().primaryKey(),
    kind: text().$type<"owner" | "agent">().notNull(),
    userEmail: text().notNull(), // the Hub user who connected
    googleEmail: text().notNull(), // the Google account they chose
    refreshToken: text().notNull(), // sealed
    scope: text().notNull(),
    connectedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  // One owner connection; one agent connection per Hub user.
  t => [uniqueIndex("drive_connections_kind_user_idx").on(t.kind, t.userEmail)],
).enableRLS();

export type DriveConnection = typeof driveConnections.$inferSelect;
