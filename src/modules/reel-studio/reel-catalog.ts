// The effects agents can pick in Reel Studio: graphic templates, transitions, zooms and sounds. This is the single
// source of truth for the order form, its previews and the renderer. Graphic templates are built only from the
// design kit's classes (reel-effects.ts designKit) and escaped field text, so agents never supply markup.
import { designKit, SOUNDS } from "./reel-effects.js";
import type { GraphicAnimation, Transition, ZoomStrength } from "./reel.model.js";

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
export function templateHtml(id: string, fields: Record<string, string>, animation: GraphicAnimation): string {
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
    kitCss: designKit({ bg: "#0A0A0A", accent: "#C9A15A", text: "#FFFFFF" }, 3),
    previews: {
      transitions: Object.fromEntries(TRANSITION_GROUPS.flatMap(g => g.items).map(i => [i.type, `${PREVIEW_BASE}/${i.type}.mp4`])),
      frame: `${PREVIEW_BASE}/frame.jpg`,
      soundBase: `${PREVIEW_BASE}/sfx/`,
    },
  };
}
