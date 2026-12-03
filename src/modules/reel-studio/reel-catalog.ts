// The effects agents can pick in Reel Studio: graphic templates, transitions, zooms and sounds. This is the single
// source of truth for the order form, its previews and the renderer. Graphic templates are built only from the
// design kit's classes (reel-effects.ts designKit) and escaped field text, so agents never supply markup.
import { readFileSync } from "node:fs";
import { z } from "zod";
import { designKit, SOUNDS } from "./reel-effects.js";
import { FONT_FACES } from "./reel-fonts.js";
import type { CardFont, CardStyle, GraphicAnimation, Transition, ZoomStrength } from "./reel.model.js";

const hex = z.string().regex(/^#[0-9a-f]{6}$/i);
/** One card's look (all optional: the reel's Look & branding fills the rest). */
export const cardStyleSchema: z.ZodType<CardStyle> = z.object({
  font: z.enum(["sans", "serif", "mono", "caps", "elegant", "montserrat", "playfair", "bebas", "poppins", "oswald"]).optional(),
  bg: hex.optional(), accent: hex.optional(), text: hex.optional(),
  position: z.enum(["top", "middle", "bottom"]).optional(),
  exit: z.enum(["fade", "slide", "pop", "none"]).optional(),
}).strict();
/** Fonts every worker has (the reel worker image ships DejaVu); each "font" is a family plus a treatment. */
export const CARD_FONTS: Record<CardFont, { name: string; css: string }> = {
  sans: { name: "Bold sans", css: "font-family:'DejaVu Sans',Arial,sans-serif" },
  serif: { name: "Classic serif", css: "font-family:'DejaVu Serif',Georgia,serif" },
  mono: { name: "Typewriter", css: "font-family:'DejaVu Sans Mono',monospace" },
  caps: { name: "All caps", css: "font-family:'DejaVu Sans',Arial,sans-serif;text-transform:uppercase;letter-spacing:3px" },
  elegant: { name: "Elegant italic", css: "font-family:'DejaVu Serif',Georgia,serif;font-style:italic" },
  montserrat: { name: "Montserrat", css: "font-family:'Montserrat','DejaVu Sans',sans-serif" },
  playfair: { name: "Playfair (luxury)", css: "font-family:'Playfair Display','DejaVu Serif',serif" },
  bebas: { name: "Bebas (headline)", css: "font-family:'Bebas Neue','DejaVu Sans',sans-serif;letter-spacing:2px;font-weight:400" },
  poppins: { name: "Poppins", css: "font-family:'Poppins','DejaVu Sans',sans-serif" },
  oswald: { name: "Oswald (condensed)", css: "font-family:'Oswald','DejaVu Sans',sans-serif;text-transform:uppercase" },
};
/** Cards sit in the bottom band (y ~1060); top and middle move the whole layer up. */
const BAND_SHIFT = { top: -860, middle: -360, bottom: 0 } as const;
const EXIT_ANIMATION = { fade: "outFade", slide: "outSlide", pop: "outPop", none: "outNone" } as const;
const LOGO = `data:image/png;base64,${readFileSync(new URL("../../../reel-assets/logo-white.png", import.meta.url)).toString("base64")}`;

export type FieldDef = {
  key: string;
  label: string;
  maxLength: number;
  /** Prefilled from the agent's profile or the picked listing. */
  source?: "agentName" | "agentPhone" | "listingPrice" | "listingAddress";
  optional?: boolean;
};
export type GraphicTemplate = {
  id: string;
  name: string;
  description: string;
  fields: FieldDef[];
  animations: GraphicAnimation[];
  /** Default on-screen seconds. */
  seconds: number;
  sound?: string;
  sample: Record<string, string>;
};

export const ANIMATIONS: GraphicAnimation[] = ["pop", "in-up", "in-left", "in-right"];
const ALL = ANIMATIONS;

export const GRAPHIC_TEMPLATES: GraphicTemplate[] = [
  {
    id: "name-card", name: "Name card", description: "Lower third with your name and role", animations: ["in-left", "in-up", "pop"], seconds: 3.5, sound: "whoosh",
    fields: [{ key: "name", label: "Name", maxLength: 40, source: "agentName" }, { key: "role", label: "Role or phone", maxLength: 40, optional: true }],
    sample: { name: "Michael Ebook", role: "Realtor" },
  },
  {
    id: "title-card", name: "Title card", description: "Big headline with an optional line under it", animations: ALL, seconds: 3, sound: "pop",
    fields: [{ key: "title", label: "Title", maxLength: 40 }, { key: "subtitle", label: "Subtitle", maxLength: 60, optional: true }],
    sample: { title: "Just listed", subtitle: "3 bed · 2 bath" },
  },
  {
    id: "listing-card", name: "Price & address", description: "Listing price with the address", animations: ALL, seconds: 4, sound: "chime",
    fields: [{ key: "price", label: "Price", maxLength: 20, source: "listingPrice" }, { key: "address", label: "Address", maxLength: 60, source: "listingAddress", optional: true }],
    sample: { price: "$489,000", address: "123 Oak Street, Chicago" },
  },
  {
    id: "cta-card", name: "Call to action", description: "What viewers should do next", animations: ALL, seconds: 3.5, sound: "ding",
    fields: [{ key: "line", label: "Message", maxLength: 40 }, { key: "contact", label: "Button text", maxLength: 30, source: "agentPhone", optional: true }],
    sample: { line: "Want a tour?", contact: "DM me" },
  },
  {
    id: "step-list", name: "Step list", description: "2–4 steps with arrows", animations: ["in-up", "pop"], seconds: 4.5, sound: "click",
    fields: [{ key: "steps", label: "Steps (separate with |)", maxLength: 80 }],
    sample: { steps: "Record|Upload|Post" },
  },
  {
    id: "check-callout", name: "Checkmark callout", description: "A tick with a short line", animations: ALL, seconds: 3, sound: "pop",
    fields: [{ key: "text", label: "Text", maxLength: 40 }],
    sample: { text: "No editing needed" },
  },
  {
    id: "kinetic-text", name: "Kinetic text", description: "Big words that pop in one by one", animations: ["pop", "in-up"], seconds: 3.5, sound: "pop",
    fields: [{ key: "text", label: "Text (up to 8 words)", maxLength: 60 }],
    sample: { text: "So much greenery here" },
  },
  {
    id: "logo-card", name: "Logo reveal", description: "The SpaceMatch logo with a light sweep", animations: ["pop", "in-up"], seconds: 3, sound: "chime",
    fields: [{ key: "tagline", label: "Line under the logo", maxLength: 40, optional: true }],
    sample: { tagline: "Your home team" },
  },
  {
    id: "stat-counter", name: "Number counter", description: "A number that counts up, with a label", animations: ["pop", "in-up"], seconds: 3.5, sound: "riser",
    fields: [{ key: "number", label: "Number (digits only)", maxLength: 7 }, { key: "prefix", label: "Before it (e.g. $)", maxLength: 3, optional: true },
      { key: "suffix", label: "After it (e.g. K, +)", maxLength: 4, optional: true }, { key: "label", label: "Label", maxLength: 40, optional: true }],
    sample: { number: "489", prefix: "$", suffix: "K", label: "List price" },
  },
  {
    id: "social-post", name: "Social post", description: "A post card with your name and a like count", animations: ["pop", "in-up", "in-left"], seconds: 4, sound: "tap",
    fields: [{ key: "name", label: "Name", maxLength: 30, source: "agentName" }, { key: "text", label: "Post text", maxLength: 80 }, { key: "likes", label: "Likes", maxLength: 6, optional: true }],
    sample: { name: "Michael Ebook", text: "Just closed on this beauty!", likes: "248" },
  },
  {
    id: "loop-badge", name: "Pulsing badge", description: "A badge that pulses with a bouncing arrow", animations: ["pop", "in-up"], seconds: 4, sound: "ding",
    fields: [{ key: "text", label: "Badge text", maxLength: 24 }],
    sample: { text: "Link in bio" },
  },
];

export const ZOOM_SCALE: Record<ZoomStrength, number> = { subtle: 1.08, medium: 1.15, strong: 1.25 };

export const TRANSITION_GROUPS: { group: string; items: { type: Transition; name: string }[] }[] = [
  { group: "Fade", items: [{ type: "fade", name: "Cross fade" }, { type: "dissolve", name: "Dissolve" }, { type: "fadeblack", name: "Fade through black" }, { type: "fadewhite", name: "Fade through white" }, { type: "hblur", name: "Cross blur" }, { type: "bloom", name: "Bloom" }] },
  { group: "Push", items: [{ type: "slideleft", name: "Push left" }, { type: "slideright", name: "Push right" }, { type: "slideup", name: "Push up" }, { type: "slidedown", name: "Push down" }, { type: "smoothleft", name: "Smooth left" }, { type: "smoothright", name: "Smooth right" }, { type: "exchange", name: "Exchange" }] },
  { group: "Wipe & reveal", items: [{ type: "wipeleft", name: "Wipe left" }, { type: "wiperight", name: "Wipe right" }, { type: "wipeup", name: "Wipe up" }, { type: "wipedown", name: "Wipe down" }, { type: "diagtl", name: "Diagonal soft wipe" }, { type: "diagbr", name: "Diagonal soft wipe (reverse)" }, { type: "revealleft", name: "Reveal left" }, { type: "revealright", name: "Reveal right" }, { type: "revealup", name: "Reveal up" }, { type: "revealdown", name: "Reveal down" }, { type: "blinds", name: "Blinds" }, { type: "hlslice", name: "Horizontal banding" }, { type: "hrslice", name: "Horizontal banding (reverse)" }, { type: "pageturn", name: "Page turn" }] },
  { group: "Zoom & motion", items: [{ type: "zoomin", name: "Zoom in" }, { type: "zoomout", name: "Zoom out" }, { type: "spin", name: "Spin" }, { type: "circleopen", name: "Circle open" }, { type: "circleclose", name: "Circle close" }, { type: "radial", name: "Radial" }, { type: "heart", name: "Heart" }, { type: "collage", name: "Collage" }] },
  { group: "Stylised", items: [{ type: "pixelize", name: "Pixelate" }, { type: "glitch", name: "Glitch" }, { type: "glitchreveal", name: "Glitch reveal" }, { type: "burn", name: "Burn" }, { type: "fire", name: "Fire" }, { type: "vdwind", name: "Liquid streaks" }, { type: "hrwind", name: "Liquid streaks (sideways)" }, { type: "drops", name: "Liquid drops" }] },
];

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const CHECK_SVG = '<svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5L20 7"/></svg>';

/** HTML fragment for a template, positioned in the card band (y 1000–1380) clear of the face and the captions. */
export function templateHtml(id: string, fields: Record<string, string>, animation: GraphicAnimation, style: CardStyle = {}): string {
  const inner = cardHtml(id, fields, animation);
  const vars = [style.bg && `--bg:${style.bg}`, style.accent && `--accent:${style.accent}`, style.text && `--text:${style.text}`,
    style.exit && style.exit !== "fade" && `--exit:${EXIT_ANIMATION[style.exit]}`, style.font && CARD_FONTS[style.font].css,
    style.position && style.position !== "bottom" && `transform:translateY(${BAND_SHIFT[style.position]}px)`].filter(Boolean);
  return vars.length ? `<div style="position:absolute;inset:0;${vars.join(";")}">${inner}</div>` : inner;
}

function cardHtml(id: string, fields: Record<string, string>, animation: GraphicAnimation): string {
  const t = GRAPHIC_TEMPLATES.find(g => g.id === id);
  if (!t) throw new Error("Unknown graphic template");
  const anim = ANIMATIONS.includes(animation) ? animation : t.animations[0]!;
  const f = (key: string) => {
    const def = t.fields.find(d => d.key === key)!;
    return escapeHtml((fields[key] ?? "").trim().slice(0, def.maxLength));
  };
  const box = "position:absolute;left:60px;top:1060px;width:960px";
  switch (id) {
    case "name-card":
      return `<div class="lower-third ${anim}" style="position:absolute;left:60px;top:1100px;max-width:900px"><div class="name">${f("name")}</div>${f("role") ? `<div class="role">${f("role")}</div>` : ""}</div>`;
    case "title-card":
      return `<div class="card ${anim}" style="${box};text-align:center"><div class="title">${f("title")}</div>${f("subtitle") ? `<div class="body accent d1 ${anim}" style="margin-top:16px">${f("subtitle")}</div>` : ""}</div>`;
    case "listing-card":
      return `<div class="card ${anim}" style="${box}"><div class="big accent">${f("price")}</div>${f("address") ? `<div class="body d1 ${anim}" style="margin-top:12px">${f("address")}</div>` : ""}</div>`;
    case "cta-card":
      return `<div class="card light ${anim}" style="${box};text-align:center"><div class="big">${f("line")}</div>${f("contact") ? `<div class="pill d1 ${anim}" style="margin-top:24px">${f("contact")}</div>` : ""}</div>`;
    case "step-list": {
      const steps = f("steps").split("|").map(s => s.trim()).filter(Boolean).slice(0, 4);
      const parts = steps.map((s, i) => `<span class="d${Math.min(i + 1, 4)} ${anim}">${s}</span>`).join('<span class="arrow">→</span>');
      return `<div class="card ${anim}" style="${box};display:flex;justify-content:center"><div class="steps">${parts}</div></div>`;
    }
    case "check-callout":
      return `<div class="card ${anim}" style="${box}"><div class="row"><div class="icon">${CHECK_SVG}</div><div class="big">${f("text")}</div></div></div>`;
    case "kinetic-text": {
      const words = f("text").split(/\s+/).filter(Boolean).slice(0, 8);
      const spans = words.map((w, i) => `<span class="kw ${anim}" style="animation-delay:${(i * 0.16).toFixed(2)}s,var(--out)">${w}</span>`).join(" ");
      return `<div class="kinetic" style="${box};text-align:center">${spans}</div>`;
    }
    case "logo-card":
      return `<div class="card ${anim}" style="${box};text-align:center"><div class="shine-wrap"><img src="${LOGO}" alt="" style="height:150px"><i class="shine"></i></div>${f("tagline") ? `<div class="body accent d1 ${anim}" style="margin-top:18px">${f("tagline")}</div>` : ""}</div>`;
    case "stat-counter": {
      const target = Math.min(9_999_999, Number.parseInt(f("number").replace(/\D/g, ""), 10) || 0);
      return `<div class="card ${anim}" style="${box};text-align:center"><div class="stat"><span class="accent">${f("prefix")}</span><span class="count" style="--target:${target}"></span><span class="accent">${f("suffix")}</span></div>${f("label") ? `<div class="body d1 ${anim}" style="margin-top:10px">${f("label")}</div>` : ""}</div>`;
    }
    case "social-post": {
      const initials = f("name").split(/\s+/).map(w => w[0] ?? "").join("").slice(0, 2).toUpperCase();
      return `<div class="card light ${anim}" style="${box}"><div class="row"><div class="avatar">${initials}</div><div><div class="body" style="font-weight:800">${f("name")}</div><div class="small">Just now</div></div></div><div class="body" style="margin:22px 0 18px">${f("text")}</div><div class="likes d2 pop">&#10084; ${f("likes") || "1"}</div></div>`;
    }
    case "loop-badge":
      return `<div class="${anim}" style="position:absolute;left:0;top:1120px;width:1080px;text-align:center"><span class="pill badge">${f("text")}</span><div class="bounce">&#8595;</div></div>`;
    default:
      throw new Error("Unknown graphic template");
  }
}

/** Static files in the frontend (frontend/public/reel-previews), built by reel-assets/previews/make-previews.sh. */
const PREVIEW_BASE = "/reel-previews";

/** Everything the order form and revision modal need to show and preview the options. */
export function catalog() {
  return {
    graphics: GRAPHIC_TEMPLATES.map(t => ({
      ...t,
      // Placeholders survive escaping, so the frontend can show the template's shape before fields are filled.
      sampleHtml: templateHtml(t.id, Object.fromEntries(t.fields.map(d => [d.key, `{{${d.key}}}`])), t.animations[0]!),
      exampleHtml: templateHtml(t.id, t.sample, t.animations[0]!),
    })),
    transitions: TRANSITION_GROUPS,
    zooms: { styles: ["push", "punch"] as const, strengths: ZOOM_SCALE },
    sounds: SOUNDS,
    animations: ANIMATIONS,
    fonts: Object.entries(CARD_FONTS).map(([id, f]) => ({ id, name: f.name })),
    fontFaces: FONT_FACES.map(f => ({ family: f.family, weight: f.weight, url: `/reel-fonts/${f.file}` })),
    kitCss: designKit({ bg: "#0A0A0A", accent: "#C9A15A", text: "#FFFFFF" }, 3),
    previews: {
      transitions: Object.fromEntries(TRANSITION_GROUPS.flatMap(g => g.items).map(i => [i.type, `${PREVIEW_BASE}/${i.type}.mp4`])),
      frame: `${PREVIEW_BASE}/frame.jpg`,
      soundBase: `${PREVIEW_BASE}/sfx/`,
    },
  };
}
