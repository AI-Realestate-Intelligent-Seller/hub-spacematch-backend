// "Send to client" (ported from Viktor's Hub, 2026-12-01): an agent sends branded decks and client
// guides as one short link (/d/<token>). The PDFs are built in the browser on /presentations and stored
// here; the public page lists them, and opens are counted so the agent sees when the client looked.
import { index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export type DocShareDoc = { kind: string; title: string; fileName: string; key: string };

export const docShares = pgTable(
  "doc_shares",
  {
    id: text().primaryKey(),
    token: text().notNull().unique(),
    agentName: text().notNull(), // the agent the PDFs are branded for
    agentEmail: text().notNull(),
    agentPhone: text(),
    createdByEmail: text().notNull(), // staff can send for an agent
    clientName: text().notNull().default(""),
    channel: text().notNull().default("copy"), // text | email | copy
    docs: jsonb().$type<DocShareDoc[]>().notNull(),
    opens: integer().notNull().default(0),
    firstOpenedAt: timestamp({ withTimezone: true }),
    lastOpenedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  t => [index("doc_shares_agent_idx").on(t.agentEmail, t.createdAt)],
).enableRLS();

export type DocShareRow = typeof docShares.$inferSelect;
