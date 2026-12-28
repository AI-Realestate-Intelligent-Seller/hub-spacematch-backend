// reZEN (Real Brokerage): an agent's own reZEN account (one per agent), connected with their personal API key.
// The key is encrypted at rest (utils/secret-box) and never sent back to the browser.
import { pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "../users/user.model.js";

export const rezenConnections = pgTable(
  "rezen_connections",
  {
    id: text().primaryKey(),
    userId: text().references(() => users.id, { onDelete: "cascade" }),
    email: text().notNull(), // the agent (lowercase)
    apiKey: text().notNull(), // sealed
    keyHint: text().notNull(), // "••••abcd"
    accountLabel: text().notNull(), // "Jane Doe · jane@real.com" from GET /users/me
    connectedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  t => [uniqueIndex("rezen_connections_email_idx").on(t.email)],
).enableRLS();

export type RezenConnection = typeof rezenConnections.$inferSelect;
