import { bigint, index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export type Clip = { id: string; name: string; role?: string; keys?: string[]; driveId?: string };
export type Payment = { code: string; amount: number; kind: "order" | "revision"; status: "awaiting" | "sent" | "confirmed"; sentAt?: number; confirmedAt?: number; confirmedBy?: string; note?: string; test?: boolean };
export type Caption = { i: number; start: number; end: number; text: string };
export type Revision = { note: string; at?: number; paid: boolean; kind?: "captions"; edits?: { i: number; text: string }[] };
export type Output = { format: string; key: string; version: number; size?: number; previewKey?: string };
export type EditSegment = { clip: number; start: number; end: number };

/** Transitions the renderer supports (ffmpeg xfade names). */
export const TRANSITIONS = ["fade", "dissolve", "fadeblack", "fadewhite", "wipeleft", "wiperight", "wipeup", "wipedown", "slideleft", "slideright", "slideup", "slidedown", "smoothleft", "smoothright", "circleopen", "circleclose", "zoomin", "radial", "hblur", "pixelize"] as const;
export type Transition = (typeof TRANSITIONS)[number];

/**
 * Effects the AI editor adds when the operator's notes ask for them. Times are in SOURCE clip seconds
 * (like segments), so they stay attached to the words they belong to; the renderer maps them onto the cut.
 */
export type EditEffects = {
  /** Push-in (gradual) or punch-in (instant) zoom over a stretch of one clip. scale 1.05–1.5. */
  zooms: { clip: number; start: number; end: number; scale: number; style: "push" | "punch" }[];
  /** Transition into the next segment: `after` is the output index of the segment it leaves. */
  transitions: { after: number; type: Transition; duration: number }[];
  /** Custom animated graphic: a self-contained HTML/CSS scene (1080x1920, transparent) shown from start to end. */
  graphics: { clip: number; start: number; end: number; label: string; html: string }[];
  /** Background music from the bundled library ("none" = no music); volume 0.05–0.4 under the voice. */
  music: { mood: string; volume: number };
  /** Sound effect from the bundled pack at a source moment. */
  sfx: { clip: number; at: number; sound: string }[];
  /** Automatic color balance + voice noise reduction. */
  cleanup: boolean;
};

export const reelAssets = pgTable("reel_assets", {
  id: text().primaryKey(),
  owner: text().notNull(),
  name: text().notNull(),
  mimeType: text().notNull(),
  size: bigint({ mode: "number" }).notNull(),
  parts: integer().notNull(),
  ready: integer().notNull().default(0),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, t => [index("reel_assets_owner_idx").on(t.owner)]).enableRLS();

export const reelOrders = pgTable("reel_orders", {
  id: text().primaryKey(),
  owner: text().notNull(),
  agentName: text().notNull(),
  tier: text().notNull(),
  price: integer().notNull(),
  free: integer().notNull(),
  status: text().notNull(),
  options: jsonb().$type<Record<string, unknown>>().notNull(),
  clips: jsonb().$type<Clip[]>().notNull(),
  notes: text(),
  payments: jsonb().$type<Payment[]>().notNull(),
  revisions: jsonb().$type<Revision[]>().notNull(),
  outputs: jsonb().$type<Output[]>().notNull(),
  captionLines: jsonb().$type<Caption[]>().notNull(),
  legacyCostCredits: integer().notNull().default(0),
  deliveryNote: text(),
  timeline: jsonb().$type<EditSegment[]>(),
  effects: jsonb().$type<EditEffects>(), // the AI editor's effects for this timeline (reused by caption-only revisions)
  version: integer().notNull().default(0),
  generation: integer().notNull().default(0),
  stage: text(),
  statusNote: text(),
  question: text(),
  answer: text(),
  queuedAt: timestamp({ withTimezone: true }),
  pickedUpAt: timestamp({ withTimezone: true }),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, t => [index("reel_orders_owner_idx").on(t.owner), index("reel_orders_status_idx").on(t.status)]).enableRLS();
export type ReelOrder = typeof reelOrders.$inferSelect;
