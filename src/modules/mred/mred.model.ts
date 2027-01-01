// MRED closed sales copied from MLS Grid, so an agent's sales can be counted (MLS Grid can't search by agent).
// Filled and kept up to date by the "mred.sync" job once an admin saves the MRED access token.
import { bigint, date, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const mlsClosedSales = pgTable(
  "mls_closed_sales",
  {
    listingId: text().primaryKey(), // the MLS number, without MLS Grid's "MRD" prefix
    closeDate: date({ mode: "string" }).notNull(),
    closePrice: bigint({ mode: "number" }), // dollars
    // MRED agent IDs (MemberMlsId), upper-case, without the "MRD" prefix
    listAgentId: text(),
    coListAgentId: text(),
    buyerAgentId: text(),
    coBuyerAgentId: text(),
    address: text(),
    city: text(),
    zip: text(),
    propertyType: text(),
    modifiedAt: timestamp({ withTimezone: true }).notNull(), // MLS Grid's ModificationTimestamp
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  t => [
    index("mls_closed_sales_list_agent_idx").on(t.listAgentId, t.closeDate),
    index("mls_closed_sales_co_list_agent_idx").on(t.coListAgentId, t.closeDate),
    index("mls_closed_sales_buyer_agent_idx").on(t.buyerAgentId, t.closeDate),
    index("mls_closed_sales_co_buyer_agent_idx").on(t.coBuyerAgentId, t.closeDate),
  ],
).enableRLS();

export type MlsClosedSale = typeof mlsClosedSales.$inferSelect;
export type NewMlsClosedSale = typeof mlsClosedSales.$inferInsert;
