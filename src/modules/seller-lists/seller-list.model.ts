// Seller lists ("Mail the neighbors"): an agent orders an owner list for up to 3 ZIPs or up to 10 building
// addresses; the worker builds it from public records (seller-list.build.ts) and the agent downloads it.
// Was sellerListOrders in Convex (Viktor pulled Realist through the MLS; we use county public records).
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

export const ORDER_STATUSES = ["queued", "building", "delivered", "failed", "cancelled"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** years: owned at least N years (0 = anyone, building orders only); types: half | both | sfr | condo; top: per ZIP, 0 = everyone. */
export type OrderFilters = { years: number; types: string; top: number; skipTrusts: boolean };
export type Building = { address: string; zip: string };
/** A file in storage (key is the S3 object key; signed links are made when the page asks). */
export type OrderFile = { kind: "details" | "mailing"; name: string; key: string; size: number };
/**
 * "Mail it for me": the list is turned into cards and mailed through Lob. One drop = one round of cards
 * (a series mails 3 drops, 4 weeks apart). status: scheduled → building → proofing → ready (pay) → mailing
 * → mailed, or failed / stopped.
 */
export type MailDrop = {
  n: number;
  status: "scheduled" | "building" | "proofing" | "ready" | "mailing" | "mailed" | "failed" | "stopped";
  code: string; // Zelle memo: SL-1002, then SL-1002-2 …
  campaignIds: string[];
  cards: number; // homes + the agent's copies
  copies: number;
  account?: "own"; // mailed from the agent's own Lob: Lob bills them, so cardAmount is 0
  listAmount: number; // the list price, on drop 1 only
  cardAmount: number;
  amount: number;
  scheduledFor?: string;
  readyAt?: string;
  approvedAt?: string;
  payment?: "paid" | "waived";
  mailedAt?: string;
  sent?: number;
  refused?: number;
  expected?: string;
  error?: string;
};
export type OrderMail = { mode: "once" | "series"; stopped?: boolean; drops: MailDrop[] };

/** Zelle: awaiting → sent (agent tapped "I sent it") → confirmed / waived (staff). */
export type OrderPayment = {
  code: string;
  amount: number;
  status: "awaiting" | "sent" | "confirmed" | "waived";
  createdAt: string;
  sentAt?: string;
  confirmedAt?: string;
  confirmedBy?: string;
  method?: "card"; // paid by card (Stripe) instead of Zelle
  note?: string;
};

export const sellerListOrders = pgTable(
  "seller_list_orders",
  {
    id: text().primaryKey(),
    code: text().notNull(), // SL-#### (also the Zelle memo)
    agentEmail: text().notNull(),
    agentName: text().notNull(),
    orderedByEmail: text().notNull(), // staff can order for an agent
    zips: jsonb().$type<string[]>().notNull(),
    buildings: jsonb().$type<Building[]>(), // set = a building order; zips = the buildings' ZIPs
    filters: jsonb().$type<OrderFilters>().notNull(),
    status: text().$type<OrderStatus>().notNull(),
    statusNote: text(), // progress line while building, or why it failed
    source: text().notNull().default("cook-county"), // where the owner records came from
    free: boolean().notNull().default(false), // the agent's first list
    homes: integer(),
    summary: jsonb().$type<Record<string, unknown>>(), // per-ZIP counts, suggested postcard groups
    files: jsonb().$type<OrderFile[]>().notNull().default([]),
    price: integer(), // dollars, frozen at delivery
    payment: jsonb().$type<OrderPayment>(),
    mail: jsonb().$type<OrderMail>(), // set = "Mail it for me"
    attempts: integer().notNull().default(0),
    queuedAt: timestamp({ withTimezone: true }),
    pickedUpAt: timestamp({ withTimezone: true }),
    deliveredAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  t => [
    uniqueIndex("seller_list_orders_code_idx").on(t.code),
    index("seller_list_orders_agent_idx").on(t.agentEmail, t.createdAt),
    index("seller_list_orders_status_idx").on(t.status),
  ],
).enableRLS();

export type SellerListOrder = typeof sellerListOrders.$inferSelect;
