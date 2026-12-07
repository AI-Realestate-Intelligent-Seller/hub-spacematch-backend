// dotloop: each agent's own dotloop connection (OAuth tokens, encrypted) and a read-only copy of their
// active loops (transactions), refreshed by the sync job. The Hub never writes to dotloop yet.
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "../users/user.model.js";

export const dotloopConnections = pgTable(
  "dotloop_connections",
  {
    id: text().primaryKey(),
    userId: text().references(() => users.id, { onDelete: "cascade" }),
    email: text().notNull(), // the agent (lowercase)
    accessToken: text().notNull(), // sealed
    refreshToken: text().notNull(), // sealed
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    scope: text().notNull().default(""),
    accountId: integer().notNull(),
    accountLabel: text().notNull(), // "Jane Doe · jane@x.com"
    profileId: integer(), // the dotloop profile whose loops are read (their default INDIVIDUAL profile)
    profileName: text(),
    enabled: boolean().notNull().default(true), // off = sync paused (Settings switch)
    loopCount: integer().notNull().default(0),
    lastSyncAt: timestamp({ withTimezone: true }),
    syncRequestedAt: timestamp({ withTimezone: true }),
    lastError: text(),
    lastErrorAt: timestamp({ withTimezone: true }),
    needsReconnect: boolean().notNull().default(false), // dotloop refused the tokens: agent connects again
    connectedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  t => [uniqueIndex("dotloop_connections_email_idx").on(t.email)],
).enableRLS();

export type DotloopOpenTask = { name: string; due: number | null; overdue: boolean };

export const dotloopLoops = pgTable(
  "dotloop_loops",
  {
    id: text().primaryKey(), // `${agentEmail}:${loopId}` (a team loop can show for two agents)
    agentEmail: text().notNull(),
    loopId: integer().notNull(),
    profileId: integer().notNull(),
    name: text().notNull(),
    status: text(), // PRE_LISTING, PRIVATE_LISTING, ACTIVE_LISTING, UNDER_CONTRACT, SOLD, …
    transactionType: text(), // LISTING_FOR_SALE, PURCHASE_OFFER, …
    loopUrl: text(),
    street: text(), // "333 Main St Unit 4"
    city: text(),
    state: text(),
    zip: text(),
    mlsNumber: text(),
    price: text(),
    closingDate: timestamp({ withTimezone: true }),
    listingDate: timestamp({ withTimezone: true }),
    expirationDate: timestamp({ withTimezone: true }),
    totalTasks: integer().notNull().default(0),
    completedTasks: integer().notNull().default(0),
    openTasks: jsonb().$type<DotloopOpenTask[]>().notNull().default([]), // incomplete tasks with a due date
    dotloopUpdatedAt: timestamp({ withTimezone: true }),
    syncedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  t => [index("dotloop_loops_agent_idx").on(t.agentEmail), index("dotloop_loops_street_idx").on(t.street)],
).enableRLS();

export type DotloopConnection = typeof dotloopConnections.$inferSelect;
export type DotloopLoopRow = typeof dotloopLoops.$inferSelect;
