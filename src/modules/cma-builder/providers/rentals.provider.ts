// Rental comparables for lease CMAs: the asking rents on Zillow's and Realtor.com's rental search pages for the
// subject's ZIP code, read through Firecrawl (about 1 credit a page). Both pages embed their results as JSON in the
// HTML; the parser walks every JSON blob it finds and keeps objects that carry an address and a monthly price, so
// a renamed field breaks one source at most, not the job. Each result becomes an "active" comparable whose list
// price is the monthly rent. NOT TESTED live here (the page shapes change; check the job log on the first runs).
import { firecrawlConfigured, scrape } from "../../../integrations/firecrawl/firecrawl.client.js";
import { config } from "../../../config/index.js";
import { BOT_WALL } from "../../property-intelligence/portals/portal.collect.js";
import type { SubjectProperty } from "../cma-builder.types.js";
import type { RawComparable } from "../engine/normalize.js";
import { type ComparableProvider, ProviderError, throwIfAborted } from "./provider.types.js";

type Json = Record<string, unknown>;
export type RentalSite = "zillow" | "realtor";
const LABEL: Record<RentalSite, string> = { zillow: "Zillow", realtor: "Realtor.com" };
const ORIGIN: Record<RentalSite, string> = { zillow: "https://www.zillow.com", realtor: "https://www.realtor.com" };
/** Monthly rents outside this range are sale prices, deposits or junk. */
const MIN_RENT = 300;
const MAX_RENT = 50_000;
const MAX_PER_SITE = 80;

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** The rental search pages for the subject's ZIP (Zillow also wants city + state in the path). */
export function rentalUrls(s: Pick<SubjectProperty, "address" | "city" | "state" | "zip">): Partial<Record<RentalSite, string>> {
  const zip = s.zip ?? s.address.match(/\b(\d{5})(?:-\d{4})?\s*$/)?.[1];
  if (!zip) return {};
  const out: Partial<Record<RentalSite, string>> = { realtor: `${ORIGIN.realtor}/apartments/${zip}` };
  if (s.city && s.state) out.zillow = `${ORIGIN.zillow}/${slug(s.city)}-${slug(s.state)}-${zip}/rentals/`;
  return out;
}

const num = (v: unknown): number | undefined => {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v !== "string") return undefined;
  const m = v.replace(/,/g, "").match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : undefined;
};
const str = (v: unknown, max = 160): string | undefined => {
  if (typeof v !== "string") return undefined;
  const t = v.replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
  return t || undefined;
};
const obj = (v: unknown): Json | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : undefined);
const first = <T>(...vs: (T | undefined)[]) => vs.find(v => v !== undefined);

/** A monthly rent from the usual price fields ("$2,150/mo", 2150, "$1,800+"). Sale-sized numbers are rejected. */
function rentOf(o: Json): number | undefined {
  const d = obj(o.description);
  const raw = first(o.unformattedPrice, o.list_price, o.list_price_min, o.price, o.rent, o.monthlyRent, d?.list_price, obj(o.offers)?.price);
  const n = num(raw);
  if (n === undefined || n < MIN_RENT || n > MAX_RENT) return undefined;
  // A price string that says it isn't monthly ("$450,000", "/wk") isn't a rent.
  if (typeof raw === "string" && /\/\s*(wk|week|day|night)/i.test(raw)) return undefined;
  return Math.round(n);
}

type Addr = { address: string; city?: string; state?: string; zip?: string };
/** "123 Main St, Chicago, IL 60651" → parts; nested address objects (Realtor.com, schema.org) too. */
function addressOf(o: Json): Addr | undefined {
  const a = o.address;
  if (typeof a === "string" && a.includes(",")) {
    const parts = a.split(",").map(p => p.trim());
    const sz = (parts[parts.length - 1] ?? "").match(/([A-Z]{2})\s*(\d{5})?/);
    return { address: str(parts[0])!, city: parts.length > 2 ? str(parts[parts.length - 2]) : undefined, state: sz?.[1], zip: sz?.[2] };
  }
  const nested = obj(a) ?? obj(obj(o.location)?.address);
  const line = str(first(nested?.line, nested?.streetAddress, o.streetAddress));
  if (!line) return undefined;
  return {
    address: line,
    city: str(first(nested?.city, nested?.addressLocality, o.city, o.addressCity)),
    state: str(first(nested?.state_code, nested?.addressRegion, nested?.state, o.state, o.addressState), 2),
    zip: str(first(nested?.postal_code, nested?.postalCode, nested?.zipcode, o.zipcode, o.addressZipcode), 10),
  };
}

function coordsOf(o: Json): { lat?: number; lng?: number } {
  const ll = obj(o.latLong) ?? obj(obj(obj(o.location)?.address)?.coordinate) ?? obj(o.coordinate) ?? obj(o.geo);
  const lat = num(first(ll?.latitude, ll?.lat, o.latitude));
  const lng = num(first(ll?.longitude, ll?.lon, ll?.lng, o.longitude));
  return lat !== undefined && lng !== undefined && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : {};
}

function urlOf(o: Json, site: RentalSite): string | undefined {
  const u = str(first(o.detailUrl, o.href, o.url, o.permalink), 400);
  if (!u) return undefined;
  if (/^https:\/\//.test(u)) return u;
  if (u.startsWith("/")) return `${ORIGIN[site]}${u}`;
  if (site === "realtor" && !u.includes("/")) return `${ORIGIN.realtor}/rentals/details/${u}`;
  return undefined;
}

/** One object → a rental comparable, or undefined when it isn't a listing with an address and a monthly rent. */
function toRental(o: Json, site: RentalSite): RawComparable | undefined {
  const rent = rentOf(o);
  const addr = rent === undefined ? undefined : addressOf(o);
  if (!rent || !addr?.address || !/\d/.test(addr.address)) return undefined;
  const d = obj(o.description) ?? obj(obj(o.hdpData)?.homeInfo);
  const id = first(o.zpid, o.property_id, o.listing_id, o.id);
  const beds = num(first(o.beds, o.bedrooms, d?.beds, d?.beds_min, d?.bedrooms));
  const baths = num(first(o.baths, o.bathrooms, d?.baths, d?.baths_consolidated, d?.baths_min, d?.bathrooms));
  const sqft = num(first(o.area, o.livingArea, o.sqft, d?.sqft, d?.sqft_min, d?.livingArea));
  return {
    sourceRecordId: typeof id === "string" || typeof id === "number" ? String(id).slice(0, 80) : undefined,
    sourceUrl: urlOf(o, site),
    status: "active",
    ...addr,
    ...coordsOf(o),
    listPrice: rent,
    beds: beds !== undefined && beds >= 0 && beds < 20 ? beds : undefined,
    baths: baths !== undefined && baths >= 0 && baths < 20 ? baths : undefined,
    sqft: sqft !== undefined && sqft >= 150 && sqft < 20_000 ? Math.round(sqft) : undefined,
    imageUrl: str(first(o.imgSrc, obj(o.primary_photo)?.href), 400),
    notes: `Asking rent on ${LABEL[site]}`,
  };
}

/** Every JSON blob in the page's <script> tags (Next.js data, JSON-LD, comment-wrapped stores). */
export function jsonBlobs(html: string): unknown[] {
  const out: unknown[] = [];
  for (const m of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    const body = m[1]!.trim().replace(/^<!--/, "").replace(/-->$/, "").trim();
    if (!/^[[{]/.test(body) || body.length > 8_000_000) continue;
    try {
      out.push(JSON.parse(body));
    } catch {
      /* not JSON */
    }
  }
  return out;
}

const key = (c: RawComparable) => `${String(c.address).toLowerCase().replace(/[^a-z0-9]/g, "")}|${c.zip ?? ""}|${c.listPrice}`;

/** Pure: a rental search page's HTML → asking-rent comparables (deduplicated, capped). */
export function parseRentals(html: string, site: RentalSite): RawComparable[] {
  const out = new Map<string, RawComparable>();
  const walk = (v: unknown, depth: number) => {
    if (depth > 40 || out.size >= MAX_PER_SITE) return;
    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1);
      return;
    }
    const o = obj(v);
    if (!o) return;
    const c = toRental(o, site);
    if (c) {
      if (!out.has(key(c))) out.set(key(c), c);
      return; // a listing's own children (photos, units) aren't separate listings
    }
    for (const x of Object.values(o)) walk(x, depth + 1);
  };
  for (const b of jsonBlobs(html)) walk(b, 0);
  return [...out.values()];
}

const sameStreet = (a: string, b: string) => a.toLowerCase().replace(/[^a-z0-9]/g, "") === b.toLowerCase().replace(/[^a-z0-9]/g, "");

export const rentalsProvider: ComparableProvider = {
  id: "rentals",
  label: "Rental listings (Zillow + Realtor.com)",
  kind: "api",
  needsBrowser: false,
  isFixture: false,
  redistributable: false,
  availability: () => (firecrawlConfigured() ? { available: true } : { available: false, reason: "Firecrawl isn't set up.", needs: ["FIRECRAWL_API_KEY"] }),
  async collect({ subject, signal, progress, log }) {
    const urls = rentalUrls(subject);
    const sites = (Object.keys(urls) as RentalSite[]).filter(s => urls[s]);
    if (!sites.length) throw new ProviderError("no zip", { agentMessage: "The subject address needs a ZIP code to search rentals." });
    await progress(`Reading rentals on ${sites.map(s => LABEL[s]).join(" and ")}`);
    const errors: string[] = [];
    const lists = await Promise.all(
      sites.map(async site => {
        try {
          const r = await scrape(urls[site]!, { proxy: config.cmaPortals.proxy, onlyMainContent: false, maxAge: config.cmaPortals.cacheHours * 3600_000, signal });
          if (BOT_WALL.test(r.markdown.slice(0, 5000))) throw new Error("showed a bot check");
          const found = parseRentals(r.rawHtml, site);
          await log("info", `${LABEL[site]} rentals: ${found.length} listings`, { url: urls[site], credits: r.creditsUsed });
          return found;
        } catch (e) {
          if (signal.aborted) throw e;
          const msg = `${LABEL[site]}: ${String((e as Error).message ?? e).slice(0, 160)}`;
          errors.push(msg);
          await log("warn", `Rental page failed: ${msg}`, { url: urls[site] });
          return [];
        }
      }),
    );
    throwIfAborted(signal);
    const seen = new Set<string>();
    const out = lists.flat().filter(c => {
      const k = `${String(c.address).toLowerCase().replace(/[^a-z0-9]/g, "")}|${c.listPrice}`;
      if (seen.has(k) || sameStreet(String(c.address), subject.street ?? subject.address.split(",")[0] ?? "")) return false;
      seen.add(k);
      return true;
    });
    if (!out.length) throw new ProviderError("no rentals", { retryable: errors.length === sites.length, agentMessage: errors.length ? `Couldn't read the rental pages (${errors.join("; ")}). Add rentals by hand or try again.` : "No rental listings were found in this ZIP code. Add rentals by hand." });
    return out;
  },
};
