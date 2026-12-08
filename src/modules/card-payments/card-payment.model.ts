// "Pay by card": one row per Stripe Checkout Session the Hub opened for an order. Money in cents.
// status: open (page opened) → paid (order settled) | expired (not paid) | problem (charged, order not
// started: already paid / cancelled / amount mismatch; Michael refunds in Stripe). "settling" is the
// short lock while one of webhook / return / re-check settles it.
import { index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const CARD_KINDS = ["list", "lob", "reel", "ad"] as const;
export type CardKind = (typeof CARD_KINDS)[number];
export type CardStatus = "open" | "settling" | "paid" | "expired" | "problem";

export const cardPayments = pgTable(
  "card_payments",
  {
    id: text().primaryKey(),
    kind: text().$type<CardKind>().notNull(),
    refId: text().notNull(), // the order / mailing id
    code: text().notNull(), // the order's payment code (same as the Zelle memo)
    label: text().notNull(),
    amountCents: integer().notNull(),
    feeCents: integer().notNull(),
    totalCents: integer().notNull(),
    agentEmail: text().notNull(),
    agentName: text().notNull(),
    startedBy: text().notNull(), // who opened the card page (staff can pay for an agent)
    backPath: text().notNull(),
    sessionId: text().notNull().unique(),
    url: text().notNull(),
    mode: text().$type<"live" | "test">().notNull(),
    status: text().$type<CardStatus>().notNull().default("open"),
    checks: integer().notNull().default(0),
    note: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    paidAt: timestamp({ withTimezone: true }),
  },
  t => [index("card_payments_ref_idx").on(t.kind, t.refId), index("card_payments_created_idx").on(t.createdAt)],
).enableRLS();

export type CardPayment = typeof cardPayments.$inferSelect;
