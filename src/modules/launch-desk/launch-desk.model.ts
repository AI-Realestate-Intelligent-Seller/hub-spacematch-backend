// Photos and videos uploaded for a listing's launch. The files are in private storage (listing-media/<listing id>/).
// The rest of the Launch desk (MLS status, TAN, facts, copy) lives in columns on the listings table.
import { bigint, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { listings } from "../listings/listing.model.js";

export const listingMedia = pgTable(
  "listing_media",
  {
    id: text().primaryKey(),
    listingId: text()
      .notNull()
      .references(() => listings.id, { onDelete: "cascade" }),
    key: text().notNull().unique(),
    name: text().notNull(),
    kind: text().$type<"photo" | "video">().notNull(),
    size: bigint({ mode: "number" }).notNull(),
    contentType: text().notNull(),
    byEmail: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  t => [index("listing_media_listing_idx").on(t.listingId)],
).enableRLS();

export type ListingMediaRow = typeof listingMedia.$inferSelect;
export type NewListingMediaRow = typeof listingMedia.$inferInsert;
