// Mailers: one campaign = one card design mailed to a set of homes; every home has its own QR code
// (/v/<code>) so scans and replies are tracked per home. "Mail it for me" (seller lists) creates one
// campaign per suggested design and mails it through Lob. Was mailCampaigns / mailHouseholds /
// agentMailAddresses in Convex.
import { index, integer, jsonb, pgTable, real, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

/** proofing → proof (Lob test render back) → sending → sent | failed */
export type LobStatus = "proofing" | "proof" | "requested" | "sending" | "sent" | "failed";

export const mailCampaigns = pgTable(
  "mail_campaigns",
  {
    id: text().primaryKey(),
    orderId: text(), // seller_list_orders.id for "Mail it for me"
    listingId: text(), // listings.id for hand-deliver cards (hand-deliver.service.ts): printed and walked, never mailed
    handMiles: real(), // length of the walking route
    printedAt: timestamp({ withTimezone: true }), // the hand-deliver print file was downloaded
    drop: integer(), // which card of the order (1, 2, 3 for a series)
    name: text().notNull(),
    design: text().notNull(),
    agentEmail: text().notNull(),
    agentName: text().notNull(),
    createdByEmail: text().notNull(),
    status: text().$type<"draft" | "print_requested" | "mailed">().notNull().default("draft"),
    note: text(),
    cost: real(),
    mailedOn: text(),
    wpCode: text(),
    wpScans: integer().notNull().default(0),
    lobMemo: text(),
    lobPayment: text().$type<"paid" | "waived">(),
    households: integer().notNull().default(0),
    scans: integer().notNull().default(0),
    scannedHouseholds: integer().notNull().default(0),
    leads: integer().notNull().default(0),
    lobStatus: text().$type<LobStatus>(),
    lobProofUrl: text(),
    lobProofThumbs: jsonb().$type<string[]>(),
    lobError: text(),
    lobAccount: text().$type<"own">(), // the agent's own Lob account (lob_connections); null = the office's
    lobMode: text().$type<"test" | "live">(),
    lobRun: integer().notNull().default(0),
    lobSent: integer().notNull().default(0),
    lobFailed: integer().notNull().default(0),
    lobExpected: text(), // latest expected delivery date (YYYY-MM-DD)
    lobAmount: real(), // dollars billed for this campaign's cards (incl. the agent's copy)
    lobApprovedAt: timestamp({ withTimezone: true }),
    lobApprovedBy: text(),
    copyLobId: text(), // the agent's own copy
    copyTo: text(),
    copyError: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  t => [uniqueIndex("mail_campaigns_wp_code_idx").on(t.wpCode), uniqueIndex("mail_campaigns_listing_design_idx").on(t.listingId, t.design), index("mail_campaigns_order_idx").on(t.orderId, t.drop), index("mail_campaigns_agent_idx").on(t.agentEmail, t.createdAt)],
).enableRLS();

export const mailHouseholds = pgTable(
  "mail_households",
  {
    id: text().primaryKey(),
    campaignId: text()
      .notNull()
      .references(() => mailCampaigns.id, { onDelete: "cascade" }),
    code: text().notNull(), // 6 characters, the QR code's /v/<code>
    nameLine: text().notNull(), // "Nick Nguyen" or "Current Homeowner"
    who: text().notNull(), // shown as "Prepared for …"
    mailAddr: text().notNull(),
    mailCity: text().notNull(),
    mailState: text().notNull(),
    mailZip: text().notNull(),
    propAddr: text().notNull(),
    propShort: text().notNull(),
    stop: integer(), // place in the walking route (hand-deliver)
    scans: integer().notNull().default(0),
    firstScanAt: timestamp({ withTimezone: true }),
    lastScanAt: timestamp({ withTimezone: true }),
    leadAt: timestamp({ withTimezone: true }),
    submissionId: text(),
    lobId: text(),
    lobError: text(),
  },
  t => [uniqueIndex("mail_households_code_idx").on(t.code), index("mail_households_campaign_idx").on(t.campaignId)],
).enableRLS();

/** Where the agent's own copy of every mailing goes (required for "Mail it for me"). */
export const agentMailAddresses = pgTable("agent_mail_addresses", {
  email: text().primaryKey(),
  name: text().notNull(),
  line1: text().notNull(),
  line2: text(),
  city: text().notNull(),
  state: text().notNull(),
  zip: text().notNull(),
  updatedBy: text().notNull(),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
}).enableRLS();

export type MailCampaign = typeof mailCampaigns.$inferSelect;
export type MailHousehold = typeof mailHouseholds.$inferSelect;
export type AgentMailAddress = typeof agentMailAddresses.$inferSelect;
