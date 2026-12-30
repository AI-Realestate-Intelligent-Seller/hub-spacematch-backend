// Seller Launch Portal tables (were convex/schema.ts: listings, listingEvents, listingMetrics,
// listingSuggestions, showingInbox). Agents manage listings in the Hub; sellers open /s/:token.
import { bigint, boolean, date, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "../users/user.model.js";

const timestamps = {
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

/** byHand: someone un-ticked it, so the daily date-based ticks leave it alone. */
export type LaunchStepState = { key: string; done: boolean; doneAt?: string; note?: string; byHand?: boolean };
/** Listing copy (launch-desk module). approvedAt is cleared when the words change. */
export type ListingCopy = { remarks?: string; tan?: string; caption?: string; draftedAt?: string; approvedAt?: string; approvedBy?: string };
export type ListingLinks = {
  zillow?: string;
  redfin?: string; // the home's Redfin page (CMA portal data)
  realtor?: string; // the home's Realtor.com page (CMA portal data)
  homes?: string; // the home's Homes.com page (typed, or from Homes.com's emails)
  website?: string;
  reel?: string;
  tour?: string;
  youtube?: string;
  tiktok?: string;
  facebook?: string;
};
/** How the last Zillow page check went. "blocked" = Zillow showed a bot check; we never get around it. */
export type ZillowCheck = { at: string; result: "ok" | "blocked" | "not_found" | "no_stats" | "error"; message: string };
/**
 * Totals read off the listing's public Zillow page (listing.zillow.ts). url/views/saves/checkedAt are set once a
 * check succeeds; lastCheck is set on every check. history keeps recent totals so weekly numbers = growth.
 */
export type ZillowPage = {
  url?: string; views?: number; saves?: number; checkedAt?: string; price?: number; homeStatus?: string; daysOnZillow?: number;
  history?: { at: string; views: number; saves: number }[];
  lastCheck?: ZillowCheck;
  /** "Connect to Zillow" (Firecrawl, or proxy + disguised browser + retries): queued → running (attempt n of N) → result. */
  connect?: ZillowConnect;
  /** Property details from the last Firecrawl read (Zillow's facts section and price history). */
  facts?: ZillowFacts;
};
/** Shown for reference only (Zillow's numbers, not ours); never used in a CMA value. */
export type ZillowFacts = {
  beds?: number; baths?: number; sqft?: number; yearBuilt?: number; homeType?: string;
  hoaMonthly?: number; pricePerSqft?: number; annualTax?: number; taxAssessed?: number; mlsNumber?: string;
  zestimate?: number; rentZestimate?: number;
  priceHistory?: { date: string; event: string; price?: number }[];
};
export type ZillowConnect = { at: string; state: "queued" | "running" | ZillowCheck["result"]; message: string; attempt?: number; attempts?: number };
/** Homes.com tags, from its emails (listing.homes-mail.ts). Times are ISO; the link itself is links.homes. */
export type HomesPage = { propertyId: string; liveAt?: string; popularAt?: string; hotAt?: string; lastEmailAt: string };
export type ReelAuto = { mediaId: string; permalink: string; views: number; matchedBy: string; checkedAt: string };
export type CoAgent = { email: string; name: string };
export type YoutubeAuto = { videoId: string; url: string; title: string; views: number; matchedBy: string; checkedAt: string };

export const listings = pgTable(
  "listings",
  {
    id: text().primaryKey(),
    address: text().notNull(),
    addressKey: text().notNull(), // normalised street, for matching ShowingTime emails / open-house sign-ins
    mlsNumber: text(),
    priceCents: bigint({ mode: "number" }), // list price in cents
    status: text().notNull().default("Preparing"),
    photoUrl: text(),
    agentUserId: text().references(() => users.id, { onDelete: "set null" }),
    agentEmail: text().notNull(), // lower-case; the agent identity across the app
    agentName: text().notNull(),
    // Co-listing agents: they see and work on the listing like the listing agent (up to 6).
    coAgents: jsonb().$type<CoAgent[]>().notNull().default([]),
    sellerName: text().notNull(),
    sellerEmail: text(),
    sellerPhone: text(),
    token: text().notNull(), // seller portal link /s/:token
    steps: jsonb().$type<LaunchStepState[]>().notNull(),
    links: jsonb().$type<ListingLinks>().notNull().default({}),
    liveDate: date({ mode: "string" }), // YYYY-MM-DD, for days on market
    zillowPage: jsonb().$type<ZillowPage>(),
    homesPage: jsonb().$type<HomesPage>(),
    loftyLeadId: text(),
    loftyError: text(),
    loftyAt: timestamp({ withTimezone: true }),
    reelAuto: jsonb().$type<ReelAuto>(),
    ytAuto: jsonb().$type<YoutubeAuto>(),
    weeklyEmail: boolean().notNull().default(false),
    // Launch desk (launch-desk module): what the office needs to enter the home in MLS and Top Agent Network (TAN).
    mlsStatus: text(), // Private | Active, as entered in MLS
    tanAt: timestamp({ withTimezone: true }), // added to Top Agent Network
    tanBy: text(),
    mediaLink: text(), // the photographer's delivery link
    facts: jsonb().$type<Record<string, string>>().notNull().default({}), // FACT_FIELDS
    copy: jsonb().$type<ListingCopy>().notNull().default({}),
    officeNotifiedAt: timestamp({ withTimezone: true }), // "ready for MLS" email queued (once)
    sellerLastSeenAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  t => [
    uniqueIndex("listings_token_idx").on(t.token),
    index("listings_agent_email_idx").on(t.agentEmail),
    index("listings_mls_idx").on(t.mlsNumber),
    index("listings_address_key_idx").on(t.addressKey),
  ],
).enableRLS();

/** Activity feed: showings, feedback (agent approves first), offers, updates, price changes. */
export const listingEvents = pgTable(
  "listing_events",
  {
    id: text().primaryKey(),
    listingId: text()
      .notNull()
      .references(() => listings.id, { onDelete: "cascade" }),
    kind: text().notNull(), // showing | cancelled | feedback | offer | update | price | approval
    status: text().notNull(), // pending | published | hidden
    title: text().notNull(),
    body: text(),
    interest: text(),
    priceOpinion: text(),
    rating: text(),
    when: text(),
    agentOnly: text(), // e.g. buyer's agent; never sent to sellers
    source: text().notNull(), // agent | showingtime | seller | homes
    externalId: text(),
    ...timestamps,
  },
  t => [
    index("listing_events_listing_idx").on(t.listingId, t.createdAt),
    index("listing_events_external_idx").on(t.externalId),
    index("listing_events_status_idx").on(t.status),
  ],
).enableRLS();

/** Weekly numbers the agent enters (Zillow + MLS have no feed). One row per listing per week. */
export const listingMetrics = pgTable(
  "listing_metrics",
  {
    id: text().primaryKey(),
    listingId: text()
      .notNull()
      .references(() => listings.id, { onDelete: "cascade" }),
    weekOf: date({ mode: "string" }).notNull(), // Monday, YYYY-MM-DD
    zillowViews: integer(),
    zillowSaves: integer(),
    mlsSaved: integer(),
    mlsMaybe: integer(),
    mlsNotInterested: integer(),
    adViews: integer(),
    adClicks: integer(),
    reelViews: integer(),
    tiktokViews: integer(),
    fbViews: integer(),
    youtubeViews: integer(),
    homesViews: integer(), // Homes.com totals so far, typed from its member dashboard
    homesFavorites: integer(),
    auto: text().array().notNull().default([]), // fields filled by code: "zillow" | "reel" | "youtube"
    zillowDays: integer(),
    enteredByEmail: text().notNull(), // "auto" when only code has written the row
    ...timestamps,
  },
  t => [uniqueIndex("listing_metrics_listing_week_idx").on(t.listingId, t.weekOf)],
).enableRLS();

/** "What we'd do next": rule-based suggestions. Agent publishes; seller sees and approves. */
export const listingSuggestions = pgTable(
  "listing_suggestions",
  {
    id: text().primaryKey(),
    listingId: text()
      .notNull()
      .references(() => listings.id, { onDelete: "cascade" }),
    ruleKey: text().notNull(), // rule id, or "custom"
    title: text().notNull(),
    why: text().notNull(),
    action: text().notNull(),
    status: text().notNull(), // draft | published | dismissed
    approvedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  t => [index("listing_suggestions_listing_idx").on(t.listingId, t.createdAt)],
).enableRLS();

/** ShowingTime emails that matched no listing (shown to admins/ops to file by hand). */
export const showingInbox = pgTable(
  "showing_inbox",
  {
    id: text().primaryKey(),
    externalId: text().notNull(),
    subject: text().notNull(),
    address: text().notNull(),
    mls: text(),
    parsed: jsonb().notNull(), // ParsedShowing
    ...timestamps,
  },
  t => [uniqueIndex("showing_inbox_external_idx").on(t.externalId)],
).enableRLS();

/** One row per address per day from Zillow "Daily Listing Report" emails (listing.zillow-mail.ts). */
export const zillowReports = pgTable(
  "zillow_reports",
  {
    id: text().primaryKey(),
    addressKey: text().notNull(),
    address: text().notNull(),
    day: date({ mode: "string" }).notNull(), // the day the numbers are for (YYYY-MM-DD)
    views: integer().notNull(),
    saves: integer().notNull(),
    externalId: text().notNull(), // "imap:<Message-ID>" of the email it came from
    ...timestamps,
  },
  t => [
    uniqueIndex("zillow_reports_address_day_idx").on(t.addressKey, t.day),
    index("zillow_reports_external_idx").on(t.externalId),
  ],
).enableRLS();

/** Homes.com emails already read (listing.homes-mail.ts), so each is put on its listing once. */
export const homesEmails = pgTable(
  "homes_emails",
  {
    id: text().primaryKey(),
    externalId: text().notNull(), // "imap:<Message-ID>"
    kind: text().notNull(), // live | popular | hot | tour | other
    listingId: text().references(() => listings.id, { onDelete: "set null" }),
    status: text().notNull(), // matched | unmatched (tried again while the scan still sees it)
    note: text().notNull(), // how it matched, or what the email said
    at: timestamp({ withTimezone: true }).notNull(),
    ...timestamps,
  },
  t => [uniqueIndex("homes_emails_external_idx").on(t.externalId)],
).enableRLS();

export type ListingRow = typeof listings.$inferSelect;
export type NewListingRow = typeof listings.$inferInsert;
export type ListingEventRow = typeof listingEvents.$inferSelect;
export type ListingMetricRow = typeof listingMetrics.$inferSelect;
export type ListingSuggestionRow = typeof listingSuggestions.$inferSelect;
export type ShowingInboxRow = typeof showingInbox.$inferSelect;
export type ZillowReportRow = typeof zillowReports.$inferSelect;
