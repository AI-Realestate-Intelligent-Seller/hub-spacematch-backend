import { boolean, index, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { listings } from "../listings/listing.model.js";
import { openHouses } from "../open-houses/open-house.model.js";
import { users } from "../users/user.model.js";

export const formSubmissions = pgTable("form_submissions", {
  id: text().primaryKey(),
  formId: text().notNull(),
  listingId: text().references(() => listings.id, { onDelete: "set null" }),
  agentEmail: text(),
  agentName: text(),
  audience: text().$type<"client" | "team" | "agent">().notNull(),
  contactName: text().notNull(),
  contactEmail: text(),
  contactPhone: text(),
  propertyAddress: text(),
  answers: jsonb().$type<Record<string, string>>().notNull(),
  isLead: boolean().notNull().default(false),
  status: text().$type<"new" | "contacted" | "done">().notNull().default("new"),
  notes: text(),
  escalatedAt: timestamp({ withTimezone: true }), // lead not marked contacted within 1 hour → Michael + Cris emailed
  // Open house sign-in tied to one event: the host's live guest list; the 3-digit code shows on the guest's pass.
  openHouseId: text().references(() => openHouses.id, { onDelete: "set null" }),
  signinVia: text().$type<"qr" | "kiosk">(),
  checkCode: text(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, t => [
  index("form_submissions_listing_form_idx").on(t.listingId, t.formId, t.createdAt),
  index("form_submissions_agent_created_idx").on(t.agentEmail, t.createdAt),
  index("form_submissions_open_house_idx").on(t.openHouseId, t.createdAt),
]).enableRLS();

export type FormSubmission = typeof formSubmissions.$inferSelect;

// Answers an agent filled in ahead of time for a client form link (POST /forms/:formId/share with answers).
// The signed link carries only this row's id; the client's form opens with these answers in place.
export const formPrefills = pgTable("form_prefills", {
  id: text().primaryKey(),
  formId: text().notNull(),
  answers: jsonb().$type<Record<string, string>>().notNull(),
  createdBy: text().references(() => users.id, { onDelete: "cascade" }),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}).enableRLS();
