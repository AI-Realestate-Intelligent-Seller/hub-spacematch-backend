// Neighborhood & marketing plan for a listing (was listingPlans in Convex). One row per listing;
// a rebuild overwrites it. Built in the worker by listing-plan.build.ts.
import { integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { listings } from "../listings/listing.model.js";

export const PLAN_STATUSES = ["queued", "building", "ready", "error"] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

export const listingPlans = pgTable(
  "listing_plans",
  {
    id: text().primaryKey(),
    listingId: text()
      .notNull()
      .references(() => listings.id, { onDelete: "cascade" }),
    status: text().$type<PlanStatus>().notNull(),
    step: text(), // progress line shown while building
    neighborhood: text(), // agent's optional hint
    notes: text(), // agent's optional "what makes this home special"
    requestedByEmail: text().notNull(),
    error: text(),
    builds: integer().notNull().default(0), // counted against the per-listing limit (staff are not capped)
    facts: jsonb().$type<Record<string, unknown>>(), // official data (census, school boundaries) shown next to the plan
    plan: jsonb().$type<Record<string, unknown>>(), // the structured write-up
    startedAt: timestamp({ withTimezone: true }),
    finishedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  t => [uniqueIndex("listing_plans_listing_idx").on(t.listingId)],
).enableRLS();

export type ListingPlanRow = typeof listingPlans.$inferSelect;
