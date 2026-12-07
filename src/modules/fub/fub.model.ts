// Follow Up Boss: an agent's own FUB account (one per agent), and which Hub leads were copied into it.
// The API key is encrypted at rest (utils/secret-box) and never sent back to the browser.
import { boolean, index, integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "../users/user.model.js";

export const fubConnections = pgTable(
  "fub_connections",
  {
    id: text().primaryKey(),
    userId: text().references(() => users.id, { onDelete: "cascade" }),
    email: text().notNull(), // the agent (lowercase); Hub leads routed to this email are copied
    apiKey: text().notNull(), // sealed
    keyHint: text().notNull(), // "••••abcd"
    accountLabel: text().notNull(), // "Jane Doe · Doe Realty" from GET /identity
    enabled: boolean().notNull().default(true),
    pushedCount: integer().notNull().default(0),
    lastPushAt: timestamp({ withTimezone: true }),
    lastError: text(),
    lastErrorAt: timestamp({ withTimezone: true }),
    connectedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  t => [uniqueIndex("fub_connections_email_idx").on(t.email)],
).enableRLS();

/** One row per Hub lead sent (or tried): makes the copy happen once even if the job runs again. */
export const fubPushes = pgTable(
  "fub_pushes",
  {
    submissionId: text().primaryKey(),
    agentEmail: text().notNull(),
    status: text().$type<"sending" | "sent" | "failed">().notNull(),
    error: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  t => [index("fub_pushes_agent_idx").on(t.agentEmail, t.createdAt)],
).enableRLS();

export type FubConnection = typeof fubConnections.$inferSelect;
