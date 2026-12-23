// Rental availability (was convex/schema.ts rentalInventorySources): luxury apartment buildings' websites the team
// shares. A building whose site has a reviewed connector (rental-inventory.defs.ts) gets its advertised units read
// hourly through Firecrawl; any other building is kept as "Needs connection".
import { boolean, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "../users/user.model.js";

export type RentalUnit = {
  unit: string;
  floorPlan?: string;
  beds: number;
  baths: number;
  sqft?: number;
  rent: number;
  /** "now", or YYYY-MM-DD. */
  availableOn: string;
};

export const rentalInventorySources = pgTable(
  "rental_inventory_sources",
  {
    id: text().primaryKey(),
    name: text().notNull(),
    neighborhood: text().notNull(),
    website: text().notNull(),
    websiteKey: text().notNull(), // host + path, to stop two rows for the same site
    addedByUserId: text().references(() => users.id, { onDelete: "set null" }),
    addedByEmail: text().notNull(),
    addedByName: text().notNull(),
    units: jsonb().$type<RentalUnit[]>().notNull().default([]),
    checkedAt: timestamp({ withTimezone: true }), // last successful read
    attemptAt: timestamp({ withTimezone: true }), // last read started
    running: boolean().notNull().default(false),
    error: text(),
    failedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  t => [uniqueIndex("rental_inventory_sources_website_key").on(t.websiteKey)],
);

export type RentalSourceRow = typeof rentalInventorySources.$inferSelect;
export type NewRentalSourceRow = typeof rentalInventorySources.$inferInsert;
