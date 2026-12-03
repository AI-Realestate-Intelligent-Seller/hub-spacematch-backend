// Checks the seller report runs on the saved CMA data (no network): where the subject facts disagree with the
// websites and the county record, whether the home is on the market, whether it is an attached/HOA home, a short
// setting line from the listing remarks, and whether prices moved over the lookback.
import { isOffMarket } from "../property-intelligence/portals/portal.parse.js";
import { type PortalPage, SITE_LABEL } from "../property-intelligence/portals/portal.types.js";
import type { CmaComparableRow, CmaReportRow } from "./cma-builder.model.js";

type Subject = CmaReportRow["subject"];
type CountyFact = { label: string; value: string | number | boolean; unit?: string };

const ON_MARKET = /^(for[\s_-]*sale|active|contingent|pending|under contract|coming[\s_-]*soon)/i;

/** What the websites say about the home today. */
export function listingState(pages: PortalPage[]): "on_market" | "off_market" | "unknown" {
  const statuses = pages.filter(p => p.ok).map(p => p.facts.status).filter((s): s is string => !!s);
  if (statuses.some(s => ON_MARKET.test(s.trim()))) return "on_market";
  if (statuses.length && statuses.every(isOffMarket)) return "off_market";
  return "unknown";
}

const TYPE_WORDS: [RegExp, string][] = [[/condo/i, "condo"], [/town/i, "townhome"], [/single|house|detached/i, "single_family"], [/multi|duplex|2-4|2–4/i, "multi_2_4"], [/lot|land/i, "land"]];
const typeOf = (s?: string) => (s ? TYPE_WORDS.find(([re]) => re.test(s))?.[1] : undefined);
const TYPE_LABEL: Record<string, string> = { condo: "condo", townhome: "townhome", single_family: "single-family", multi_2_4: "2–4 unit", land: "lot" };

const countyValue = (facts: CountyFact[], ...labels: string[]) => facts.find(f => labels.includes(f.label))?.value;
const numberIn = (v: unknown) => typeof v === "number" ? v : typeof v === "string" ? Number(v.replace(/[^\d.]/g, "")) || undefined : undefined;

/** Plain-language differences per fact label, e.g. { Bedrooms: "Zillow, Redfin and Realtor.com: 3 · County record: 3" }. */
export function factDifferences(subject: Subject, pages: PortalPage[], countyFacts: CountyFact[]): Record<string, string> {
  const ok = pages.filter(p => p.ok);
  const out: Record<string, string> = {};
  const describe = (label: string, ours: string | undefined, site: (p: PortalPage) => string | undefined, county: string | undefined) => {
    if (ours == null) return;
    const bySite = new Map<string, string[]>();
    for (const p of ok) {
      const v = site(p);
      if (v != null && v !== ours) bySite.set(v, [...(bySite.get(v) ?? []), SITE_LABEL[p.site]]);
    }
    const parts = [...bySite.entries()].map(([v, sites]) => `${sites.length > 1 ? `${sites.slice(0, -1).join(", ")} and ${sites.at(-1)}` : sites[0]}: ${v}`);
    if (county != null && county !== ours) parts.push(`County record: ${county}`);
    if (parts.length) out[label] = parts.join(" · ");
  };
  const n = (v?: number | null) => (v == null || Number.isNaN(v) ? undefined : String(v));
  describe("Bedrooms", n(subject.beds), p => n(p.facts.beds), n(numberIn(countyValue(countyFacts, "Bedrooms"))));
  describe("Bathrooms", n(subject.baths), p => (p.facts.baths ? n(p.facts.baths) : undefined), n(numberIn(countyValue(countyFacts, "Bathrooms"))));
  describe("Living area", n(subject.sqft), p => n(p.facts.sqft), n(numberIn(countyValue(countyFacts, "Assessor exterior building area", "Condo unit area"))));
  describe("Year built", n(subject.yearBuilt), p => n(p.facts.yearBuilt), n(numberIn(countyValue(countyFacts, "Year built"))));
  const ourType = subject.propertyType;
  describe("Property", TYPE_LABEL[ourType] ?? ourType, p => { const t = typeOf(p.facts.propertyType); return t ? TYPE_LABEL[t] : undefined; },
    (() => { const t = typeOf(String(countyValue(countyFacts, "Property type") ?? "")); return t ? TYPE_LABEL[t] : undefined; })());
  return out;
}

/** Condo, townhome or HOA home: the FHA-approval and rental-cap notes only apply to these. */
export function isAttachedHome(subject: Subject, pages: PortalPage[], countyFacts: CountyFact[]): boolean {
  if (subject.propertyType === "condo" || subject.propertyType === "townhome") return true;
  if (pages.some(p => p.ok && (p.facts.hoaMonthly ?? 0) > 0)) return true;
  if ((subject.features ?? []).some(f => /^HOA\b/i.test(f))) return true;
  const types = [...pages.filter(p => p.ok).map(p => p.facts.propertyType), String(countyValue(countyFacts, "Property type") ?? "")];
  return types.some(t => typeOf(t) === "condo" || typeOf(t) === "townhome");
}

const SETTING = /\b(near|nearby|close to|steps (from|to)|minutes? (from|to)|walk(ing)? distance|neighbo(u)?rhood|(located|situated) (in|near|on|within|close)|community|transit|train|school)\b/i;
const BOILERPLATE = /^(this (home|property) is located at|welcome to \d|whether\b|schedule|don.t miss)/i;

/** Up to two sentences from the listing remarks that describe the setting. */
export function settingSentences(description?: string): string | undefined {
  if (!description) return undefined;
  // Split only where a sentence ends ("0.3 miles" stays whole).
  const sentences = description.replace(/\s+/g, " ").split(/(?<=[.!?])\s+(?=[A-Z"“])/);
  const picked = sentences.map(s => s.trim()).filter(s => SETTING.test(s) && !BOILERPLATE.test(s) && s.length <= 300).slice(0, 2);
  return picked.length ? picked.join(" ") : undefined;
}

/** First sentence of a comparable's listing remarks, cut to a headline. */
export function remarksHeadline(description?: string): string | undefined {
  const first = description?.replace(/\s+/g, " ").split(/(?<=[.!?])\s+(?=[A-Z"“])/)[0]?.trim();
  if (!first) return undefined;
  return first.length > 170 ? `${first.slice(0, 167).replace(/\s+\S*$/, "")}…` : first;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

export type MarketTrend = { direction: "flat" | "rising" | "falling"; changePct: number; basis: "price per sq ft" | "price"; earlier: { count: number; median: number; from: string; to: string }; later: { count: number; median: number; from: string; to: string } };

/** Older half vs newer half of the collected closed sales. Needs 4+ sales in each half. */
export function marketTrend(comps: Pick<CmaComparableRow, "status" | "soldDate" | "soldPrice" | "sqft">[]): MarketTrend | null {
  const sales = comps.filter(c => c.status === "sold" && c.soldDate && c.soldPrice && c.soldPrice > 0).sort((a, b) => a.soldDate!.localeCompare(b.soldDate!));
  if (sales.length < 8) return null;
  const withSize = sales.filter(c => c.sqft && c.sqft > 300);
  const usePpsf = withSize.length >= 8;
  const rows = usePpsf ? withSize : sales;
  const half = Math.floor(rows.length / 2);
  const earlier = rows.slice(0, half);
  const later = rows.slice(rows.length - half);
  const value = (c: (typeof rows)[number]) => (usePpsf ? c.soldPrice! / c.sqft! : c.soldPrice!);
  const a = median(earlier.map(value));
  const b = median(later.map(value));
  const changePct = Math.round(((b - a) / a) * 1000) / 10;
  const side = (xs: typeof rows, m: number) => ({ count: xs.length, median: Math.round(m), from: xs[0]!.soldDate!.slice(0, 10), to: xs.at(-1)!.soldDate!.slice(0, 10) });
  return { direction: Math.abs(changePct) < 3 ? "flat" : changePct > 0 ? "rising" : "falling", changePct, basis: usePpsf ? "price per sq ft" : "price", earlier: side(earlier, a), later: side(later, b) };
}

/** "Kitchen (2021): new cabinets" → { item: "Kitchen", year: "2021", notes: "new cabinets" } (how the CMA request form sends upgrades). */
export function splitFeature(feature: string): { item: string; year?: string; notes?: string } {
  const m = feature.match(/^(.+?)\s*\(([^)]{1,20})\)(?::\s*(.+))?$/);
  if (m) return { item: m[1]!.trim(), year: m[2]!.trim(), ...(m[3] ? { notes: m[3].trim() } : {}) };
  return { item: feature.trim() };
}

/** A labelled line ("Known issues: …") from the request's instructions text. */
export function instructionLine(instructions: string | null | undefined, label: string): string | undefined {
  const re = new RegExp(`^${label}:\\s*(.+)$`, "im");
  return instructions?.match(re)?.[1]?.trim() || undefined;
}

// Buyer-reaction allowances for known issues (planning figures, not contractor bids), as in the sample report.
const ALLOWANCES: [RegExp, string, number][] = [
  [/kitchen/i, "Kitchen needs work", 15_000],
  [/bath/i, "Bathroom needs work", 10_000],
  [/roof/i, "Roof", 12_000],
  [/furnace|hvac|\bac\b|air condition|boiler/i, "Heating / cooling", 6_000],
  [/water heater/i, "Water heater", 1_500],
  [/window/i, "Windows", 8_000],
  [/paint|floor|carpet|refinish/i, "Paint and floors", 8_000],
  [/basement|water|leak|moisture/i, "Basement water / leaks", 7_500],
  [/electric|panel|wiring/i, "Electrical", 5_000],
  [/plumb|pipe/i, "Plumbing", 5_000],
  [/foundation|crack|structural/i, "Foundation / structure", 15_000],
];

/** Known issues split into items, each with the allowance buyers are likely to deduct (null when unknown). */
export function issueAllowances(knownIssues?: string): { issue: string; label: string; allowance: number | null }[] {
  if (!knownIssues) return [];
  const items = knownIssues.split(/[;\n]|,(?![^(]*\))|\.\s+/).map(x => x.trim().replace(/\.$/, "")).filter(x => x.length > 2);
  const seen = new Set<string>();
  return items.map(issue => {
    const hit = ALLOWANCES.find(([re]) => re.test(issue));
    const label = hit?.[1] ?? "Other";
    const allowance = hit && !seen.has(label) ? hit[2] : null;
    if (hit) seen.add(label);
    return { issue, label, allowance };
  });
}
