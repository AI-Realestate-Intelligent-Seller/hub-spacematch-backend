// Pure Zillow page parsers (tested), shared by the listing Zillow check and the CMA portal data.
// No I/O and no browser imports, so any module can use them without loading Playwright.
import type { ZillowFacts } from "../modules/listings/listing.model.js";

export type ZillowStats = { views: number; saves: number; daysOnZillow?: number; homeStatus?: string; price?: number; contingent?: boolean; facts?: ZillowFacts };

/** Pure parser (tested): page text + HTML → numbers, or null when the page has no views/saves block. */
export function parseZillowPage(text: string, html: string): ZillowStats | null {
  const flat = text.replace(/\s+/g, " ");
  const sep = String.raw`\s*(?:[|·•]\s*)?`; // Zillow separates these with "|", "·" or just spacing
  const m = flat.match(new RegExp(String.raw`([\d,]+)${sep}views?${sep}([\d,]+)${sep}saves?`, "i"));
  if (!m) return null;
  const out: ZillowStats = { views: Number(m[1]!.replace(/,/g, "")), saves: Number(m[2]!.replace(/,/g, "")) };
  const d = flat.match(new RegExp(String.raw`(\d+)\s*(days?|hours?|minutes?)${sep}on Zillow`, "i"));
  if (d) out.daysOnZillow = /day/i.test(d[2]!) ? Number(d[1]) : 0;
  const status = html.match(/\\?"homeStatus\\?":\\?"([A-Z_]+)/);
  if (status) out.homeStatus = status[1];
  const price = html.match(/\\?"price\\?":(\d{4,9})[,}]/);
  // Only trust the embedded price if the same price is shown on the page (it could be a nearby home's).
  if (price && flat.includes(`$${Number(price[1]).toLocaleString("en-US")}`)) out.price = Number(price[1]);
  const contingent = html.match(/\\?"contingentListingType\\?":\\?"?([A-Za-z_]+)/);
  if (contingent && contingent[1]!.toLowerCase() !== "null") out.contingent = true;
  return out;
}

/** Firecrawl markdown → plain text: drops images, keeps link text, removes bold/italic markers. */
export function markdownToText(md: string) {
  return md
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_]{1,3}/g, " ");
}

const num = (v: string | undefined) => {
  if (!v) return undefined;
  const n = Number(v.replace(/[$,\s]/g, ""));
  return Number.isFinite(n) ? n : undefined;
};

/** Pure parser (tested): Zillow page markdown (from Firecrawl) → property details. Missing ones are left out. */
export function parseZillowFacts(md: string): ZillowFacts {
  const text = markdownToText(md);
  const facts: ZillowFacts = {};
  // The facts section is "- Label: value" bullets; the first occurrence of each label wins.
  const fields = new Map<string, string>();
  for (const m of text.matchAll(/^\s*-\s+([^:\n]{2,60}):\s*(.+?)\s*$/gm)) {
    const k = m[1]!.trim().toLowerCase();
    if (!fields.has(k)) fields.set(k, m[2]!.trim());
  }
  const get = (k: string) => fields.get(k);
  const first = (v: string | undefined) => v?.match(/\$?\s*([\d,]+(?:\.\d+)?)/)?.[1];
  facts.beds = num(first(get("bedrooms")));
  facts.baths = num(first(get("bathrooms")));
  facts.sqft = num(first(get("total interior livable area")));
  facts.yearBuilt = num(first(get("year built")));
  facts.homeType = get("home type");
  const hoa = get("hoa fee");
  if (hoa) {
    const v = num(first(hoa));
    if (v !== undefined) facts.hoaMonthly = /annual|year/i.test(hoa) ? Math.round(v / 12) : /quarter/i.test(hoa) ? Math.round(v / 3) : v;
  }
  facts.pricePerSqft = num(first(get("price per square foot")));
  facts.annualTax = num(first(get("annual tax amount")));
  facts.taxAssessed = num(first(get("tax assessed value")));
  // "MLS #123", "MLS GRID #123"; never the lender's "NMLS #10287" in the page footer.
  facts.mlsNumber = text.match(/(?<![A-Z])MLS(?:\s+GRID)?\s*#\s*:?\s*((?:[A-Z]{1,3})?\d[\d-]{3,})/i)?.[1];
  facts.zestimate = num(text.match(/(?<!Rent\s)Zestimate®?\s*\$([\d,]{4,})/)?.[1]);
  facts.rentZestimate = num(text.match(/Rent Zestimate®?\s*\$([\d,]{3,})/)?.[1]);
  // Price history table rows: | 11/25/2026 | Price change | $355,000-3.8%$209/sqft |
  const history: NonNullable<ZillowFacts["priceHistory"]> = [];
  for (const m of md.matchAll(/^\|\s*(\d{1,2}\/\d{1,2}\/\d{4})\s*\|\s*([^|]+?)\s*\|\s*([^|]*)\|/gm)) {
    const price = num(m[3]!.match(/\$([\d,]{3,})/)?.[1]);
    history.push({ date: m[1]!, event: m[2]!.trim(), ...(price ? { price } : {}) });
    if (history.length >= 20) break;
  }
  if (history.length) facts.priceHistory = history;
  for (const k of Object.keys(facts) as (keyof ZillowFacts)[]) if (facts[k] === undefined) delete facts[k];
  return facts;
}

