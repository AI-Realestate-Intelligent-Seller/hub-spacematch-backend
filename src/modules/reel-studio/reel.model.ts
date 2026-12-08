import { bigint, index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/** audio: keep or mute this clip's own sound; volume 0–2 (1 = as recorded); trim = the part of the clip to use (seconds). */
export type Clip = { id: string; name: string; role?: string; keys?: string[]; driveId?: string; audio?: "keep" | "mute"; volume?: number; trim?: { start: number; end: number } };
export type Payment = { code: string; amount: number; kind: "order" | "revision"; status: "awaiting" | "sent" | "confirmed"; sentAt?: number; confirmedAt?: number; confirmedBy?: string; method?: string; note?: string; test?: boolean }; // method: "card" when paid by Stripe
export type Caption = { i: number; start: number; end: number; text: string };
export type Revision = { note: string; at?: number; paid: boolean; kind?: "captions" | "effects"; edits?: { i: number; text: string }[]; effects?: EditEffects };
export type Output = { format: string; key: string; version: number; size?: number; previewKey?: string };
export type EditSegment = { clip: number; start: number; end: number };

/** Transitions the renderer supports: ffmpeg xfade names, plus the studio ones rendered in the browser. */
export const TRANSITIONS = ["fade", "dissolve", "fadeblack", "fadewhite", "wipeleft", "wiperight", "wipeup", "wipedown", "slideleft", "slideright", "slideup", "slidedown", "smoothleft", "smoothright", "circleopen", "circleclose", "zoomin", "radial", "hblur", "pixelize",
  // ffmpeg xfade presets added Dec 2026
  "diagtl", "diagbr", "hlslice", "hrslice", "revealleft", "revealright", "revealup", "revealdown", "vdwind", "hrwind",
  // "Studio" transitions drawn in the browser (reel-studio-transitions.ts)
  "burn", "fire", "blinds", "bloom", "collage", "exchange", "pageturn", "drops", "glitch", "glitchreveal", "zoomout", "spin", "heart"] as const;
export type Transition = (typeof TRANSITIONS)[number];

/**
 * Effects the AI editor adds when the operator's notes ask for them. Times are in SOURCE clip seconds
 * (like segments), so they stay attached to the words they belong to; the renderer maps them onto the cut.
 */
/** Where an effect came from: an agent pick (exact placement) or the AI editor (from the notes). Missing = "ai". */
type Provenance = { source?: "pick" | "ai" };
export type GraphicAnimation = "in-up" | "in-left" | "in-right" | "pop";
export type ZoomStrength = "subtle" | "medium" | "strong";
export type ZoomFocus = "center" | "top" | "bottom" | "left" | "right";
export type CardFont = "sans" | "serif" | "mono" | "caps" | "elegant" | "montserrat" | "playfair" | "bebas" | "poppins" | "oswald";
/** The agent's look for one card; anything left out uses the reel's Look & branding. */
export type CardStyle = { font?: CardFont; bg?: string; accent?: string; text?: string; position?: "top" | "middle" | "bottom"; exit?: "fade" | "slide" | "pop" | "none" };
export type EditEffects = {
  /** Push-in (gradual) or punch-in (instant) zoom over a stretch of one clip. scale 1.05–1.5. */
  zooms: ({ clip: number; start: number; end: number; scale: number; style: "push" | "punch"; focus?: ZoomFocus } & Provenance)[];
  /** Transition into the next segment: `after` is the output index of the segment it leaves. */
  transitions: ({ after: number; type: Transition; duration: number } & Provenance)[];
  /** Animated graphic: a self-contained HTML/CSS scene (1080x1920, transparent) shown from start to end. Template graphics keep their inputs. */
  graphics: ({ clip: number; start: number; end: number; label: string; html: string; template?: string; animation?: GraphicAnimation; fields?: Record<string, string>; style?: CardStyle } & Provenance)[];
  /** Background music from the bundled library ("none" = no music); volume 0.05–0.4 under the voice. */
  music: { mood: string; volume: number };
  /** Sound effect from the bundled pack at a source moment. */
  sfx: ({ clip: number; at: number; sound: string; volume?: number } & Provenance)[];
  /** Automatic color balance + voice noise reduction. */
  cleanup: boolean;
  /** The agent's own photos or clips shown full-screen over the reel (the speaker keeps talking underneath). */
  media?: ({ clip: number; start: number; end: number; asset: string; fit: "cover" | "contain"; motion: "kenburns" | "none"; label: string } & Provenance)[];
};

/** Where an agent wants a picked effect: times are SOURCE clip seconds for "custom". */
export type Placement = { at: "start" } | { at: "end" } | { at: "between" } | { at: "custom"; clip: number; t: number; also?: { clip: number; t: number }[] } | { at: "ai" } | { at: "scene"; n: number };
/** An effect the agent chose in the order form (options.effectPicks). */
export type EffectPick =
  | { kind: "transition"; style: Transition; placement: Placement; sound?: string; duration?: number; mix?: Transition[]; mixOrder?: "order" | "shuffle" }
  | { kind: "zoom"; style: "push" | "punch"; strength: ZoomStrength; placement: Placement; seconds?: number; focus?: ZoomFocus }
  | { kind: "graphic"; template: string; animation: GraphicAnimation; fields: Record<string, string>; placement: Placement; seconds?: number; sound?: string; style?: CardStyle }
  | { kind: "sfx"; sound: string; placement: Placement; volume?: number }
  /** An uploaded photo or clip ("hub:<id>") shown full-screen; hint tells the AI when it fits ("when I talk about the parks"). */
  | { kind: "media"; asset: string; placement: Placement; seconds?: number; fit?: "cover" | "contain"; motion?: "kenburns" | "none"; hint?: string };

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
