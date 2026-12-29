// A person's own Lob account: their postcards are printed, mailed and billed there instead of on the office's Lob.
// The keys are encrypted at rest (utils/secret-box) and never sent back to the browser.
import { pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "../users/user.model.js";

export const lobConnections = pgTable(
  "lob_connections",
  {
    id: text().primaryKey(),
    userId: text().references(() => users.id, { onDelete: "cascade" }),
    email: text().notNull(), // lowercase; mailings for this agent use these keys
    testKey: text().notNull(), // sealed; proofs are always made with it (free)
    testHint: text().notNull(), // "••••abcd"
    liveKey: text(), // sealed; none = test runs only, nothing is printed
    liveHint: text(),
    connectedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  t => [uniqueIndex("lob_connections_email_idx").on(t.email)],
).enableRLS();

export type LobConnection = typeof lobConnections.$inferSelect;
