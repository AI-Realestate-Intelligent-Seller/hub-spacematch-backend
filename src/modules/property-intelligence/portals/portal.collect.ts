// Collects the subject's Zillow, Redfin and Realtor.com pages for a CMA: ONE Firecrawl request per portal with the
// basic proxy (1 credit each), so a full run costs about 3 credits. Each page is saved as a backup (markdown + raw
// HTML), parsed (portal.parse.ts), merged with the county record, and its photos are stored for the report.
// Free extras: the Cook County building record for the subject, and county sale dates + Census locations for the
// comparables the portals list (so they can enter the valuation).
import { createHash } from "node:crypto";
import { config } from "../../../config/index.js";
import { firecrawlConfigured, scrape } from "../../../integrations/firecrawl/firecrawl.client.js";
import { putObject } from "../../../integrations/storage/storage.client.js";
import { logger } from "../../../utils/logger.js";
import type { RawComparable } from "../../cma-builder/engine/normalize.js";
import { cookBuilding, cookSale, geocode } from "./portal.county.js";
import { type Discovery, discoverPortalLinks } from "./portal.discover.js";
import { PARSERS } from "./portal.parse.js";
import { type CountyBuilding, emptyPage, type FactRow, PORTAL_SITES, type PortalPage, type PortalSite, type PortalsResult, SITE_LABEL } from "./portal.types.js";

export const BOT_WALL = /press (and|&) hold|verify you are (a )?human|are you a robot|access to this page has been denied|px-captcha|unusual traffic/i;
const HOSTS: Record<PortalSite, RegExp> = { zillow: /(^|\.)zillow\.com$/, redfin: /(^|\.)redfin\.com$/, realtor: /(^|\.)realtor\.com$/ };
const MAX_COMP_LOOKUPS = 12;

export const portalsEnabled = () => firecrawlConfigured() && config.cmaPortals.sites.some(s => (PORTAL_SITES as readonly string[]).includes(s));

/** A pasted portal link, checked to be that portal's own page. */
export function portalUrl(site: PortalSite, raw: string | undefined | null): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(raw.trim());
    return u.protocol === "https:" && HOSTS[site].test(u.hostname) ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** Zillow's address lookup lands on the home's page when the address matches (one request, one credit). */
const zillowLookup = (address: string) => `https://www.zillow.com/homes/${encodeURIComponent(address.replace(/\s+/g, "-")).replace(/%2C/gi, ",")}_rb/`;

async function savePhoto(url: string, key: string, signal: AbortSignal): Promise<boolean> {
  try {
    const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (SpaceMatch Hub CMA)" }, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) });
    const type = r.headers.get("content-type") ?? "";
    if (!r.ok || !type.startsWith("image/")) return false;
    const body = Buffer.from(await r.arrayBuffer());
    if (body.length < 2_000 || body.length > 4_000_000) return false;
    await putObject(key, body, type.includes("webp") ? "image/webp" : type.includes("png") ? "image/png" : "image/jpeg", signal);
    return true;
  } catch {
    return false;
  }
}

// ---------- Facts side by side ----------

const FACTS: { key: string; label: string; county?: keyof CountyBuilding; numeric?: boolean; tolerance?: number }[] = [
  { key: "listPrice", label: "List price", numeric: true },
  { key: "beds", label: "Bedrooms", county: "beds", numeric: true },
  { key: "baths", label: "Bathrooms", county: "fullBaths", numeric: true },
  { key: "sqft", label: "Living area (sq ft)", county: "sqft", numeric: true, tolerance: 0.05 },
  { key: "lotSqft", label: "Lot (sq ft)", county: "lotSqft", numeric: true, tolerance: 0.05 },
  { key: "yearBuilt", label: "Year built", county: "yearBuilt", numeric: true },
  { key: "stories", label: "Stories", county: "stories" },
  { key: "garageSpaces", label: "Garage", county: "garage" },
  { key: "basement", label: "Basement", county: "basement" },
  { key: "cooling", label: "Cooling", county: "cooling" },
  { key: "heating", label: "Heating", county: "heating" },
  { key: "construction", label: "Construction", county: "exterior" },
  { key: "annualTax", label: "Annual tax", numeric: true },
  { key: "mlsNumber", label: "MLS #" },
  { key: "status", label: "Status" },
];
const show = (v: unknown, key: string) =>
  v === undefined || v === null || v === "" ? undefined : typeof v === "number" ? (key === "listPrice" || key === "annualTax" ? `$${Math.round(v).toLocaleString("en-US")}` : v.toLocaleString("en-US")) : String(v);

export function factRows(pages: PortalPage[], county: CountyBuilding | undefined, subject: Record<string, unknown>): FactRow[] {
  return FACTS.map(f => {
    const values: FactRow["values"] = {};
    const nums: number[] = [];
    const subj = show(subject[f.key], f.key);
    if (subj) values.subject = subj;
    for (const p of pages.filter(x => x.ok)) {
      const v = (p.facts as Record<string, unknown>)[f.key];
      const s = show(v, f.key);
      if (s) values[p.site] = s;
      if (f.numeric && typeof v === "number") nums.push(v);
    }
    const c = f.county ? county?.[f.county] : undefined;
    const cs = show(c, f.key);
    if (cs) values.county = cs;
    if (f.numeric && typeof c === "number") nums.push(c);
    let conflict = false;
    if (f.numeric && nums.length > 1) {
      const lo = Math.min(...nums);
      const hi = Math.max(...nums);
      conflict = f.tolerance ? (hi - lo) / Math.max(1, hi) > f.tolerance : hi !== lo;
    } else if (f.key === "cooling") {
      const all = Object.values(values).map(v => v!.toLowerCase());
      conflict = all.some(v => /no central|none/.test(v)) && all.some(v => /central air/.test(v) && !/no central/.test(v));
    }
    return { key: f.key, label: f.label, values, conflict };
  }).filter(r => Object.keys(r.values).length > 0);
}

// ---------- Collection ----------

export type CollectPortalsInput = {
  reportId: string;
  listingId: string;
  address: string;
  links: Partial<Record<PortalSite, string>>;
  pin?: string;
  cookCounty: boolean;
  subject: Record<string, unknown>;
  signal: AbortSignal;
  progress: (note: string) => Promise<void>;
  /** Tests only: replace the Firecrawl search. */
  discover?: (address: string) => Promise<Discovery | undefined>;
  /** Tests only: serve saved pages instead of calling Firecrawl. */
  fetchPage?: (url: string) => Promise<Awaited<ReturnType<typeof scrape>>>;
};

export async function collectPortals(i: CollectPortalsInput): Promise<PortalsResult & { candidates: (RawComparable & { site: PortalSite })[] }> {
  const sites = PORTAL_SITES.filter(s => config.cmaPortals.sites.includes(s));
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const notes: string[] = [];
  // Missing links: one Firecrawl search finds the portal pages for this address (about 2 credits).
  const links = { ...i.links };
  let discovered: Discovery | undefined;
  if (config.cmaPortals.search && sites.some(s => !portalUrl(s, links[s]))) {
    await i.progress("Searching the web for this home's listing pages");
    discovered = await (i.discover ? i.discover(i.address) : discoverPortalLinks(i.address, i.signal));
    if (discovered?.error) notes.push(`Search: ${discovered.error}`);
    for (const s of sites) if (!portalUrl(s, links[s]) && discovered?.links[s]) links[s] = discovered.links[s];
  }
  await i.progress(`Reading ${sites.map(s => SITE_LABEL[s]).join(", ")}`);
  const pages = await Promise.all(
    sites.map(async (site): Promise<PortalPage> => {
      const url = portalUrl(site, links[site]) ?? (site === "zillow" ? zillowLookup(i.address) : undefined);
      if (!url) return { ...emptyPage(site, ""), error: `${SITE_LABEL[site]} has no page for this address in the search results. Paste the link in the CMA request to include it.` };
      try {
        const r = i.fetchPage ? await i.fetchPage(url) : await scrape(url, { proxy: config.cmaPortals.proxy, onlyMainContent: false, maxAge: 0, signal: i.signal });
        const base = `cma-sources/${i.listingId}/${i.reportId}/${site}-${stamp}`;
        await Promise.all([
          putObject(`${base}.md`, Buffer.from(r.markdown, "utf8"), "text/markdown; charset=utf-8", i.signal),
          putObject(`${base}.html`, Buffer.from(r.rawHtml, "utf8"), "text/html; charset=utf-8", i.signal),
        ]).catch(e => logger.warn("cma portals: backup not saved", { site, error: String(e) }));
        if (BOT_WALL.test(r.markdown.slice(0, 5000))) return { ...emptyPage(site, url), error: `${SITE_LABEL[site]} showed a bot check.`, creditsUsed: r.creditsUsed };
        if (site === "zillow" && !/\/homedetails\//.test(r.url)) {
          return { ...emptyPage(site, url), error: "Zillow didn't match the address to one home. Paste the Zillow link in the CMA request.", creditsUsed: r.creditsUsed };
        }
        const page = PARSERS[site](r.markdown, r.rawHtml, r.url);
        return { ...page, creditsUsed: r.creditsUsed, backup: { markdownKey: `${base}.md`, htmlKey: `${base}.html` }, ...(page.ok ? {} : { error: `Couldn't read the ${SITE_LABEL[site]} page.` }) };
      } catch (e) {
        if (i.signal.aborted) throw e;
        return { ...emptyPage(site, url), error: String((e as Error).message ?? e).slice(0, 200) };
      }
    }),
  );
  for (const p of pages) if (p.error) notes.push(`${SITE_LABEL[p.site]}: ${p.error}`);

  // County building record for the subject (free).
  let county: CountyBuilding | undefined;
  const pin = i.pin ?? pages.map(p => p.facts.parcel).find(Boolean);
  if (i.cookCounty && pin) county = await cookBuilding(pin, i.signal).catch(() => undefined);

  // Subject photos: the portal with the most of them (Zillow often keeps only a few for off-market homes, while
  // Redfin/Realtor.com still carry the full last-listing gallery). Ties keep the portal order (Zillow first).
  const photos: PortalsResult["photos"] = [];
  const src = pages.filter(p => p.ok && p.photos.length).reduce<PortalPage | undefined>((best, p) => (!best || p.photos.length > best.photos.length ? p : best), undefined);
  if (src && config.cmaPortals.photos > 0) {
    await i.progress("Saving property photos");
    const picks = src.photos.slice(0, config.cmaPortals.photos);
    const saved = await Promise.all(picks.map((u, n) => savePhoto(u, `cma-photos/${i.reportId}/subject-${n + 1}`, i.signal)));
    saved.forEach((ok, n) => ok && photos.push({ key: `cma-photos/${i.reportId}/subject-${n + 1}`, source: src.site }));
  }

  // Comparables listed on the portals → candidates for the valuation (dated + located with free lookups).
  await i.progress("Checking the comparables the portals list");
  const seen = new Set<string>();
  const comps = pages.flatMap(p => p.comps.map(c => ({ ...c, site: p.site })));
  const candidates: (RawComparable & { site: PortalSite })[] = [];
  const compPhotos: Record<string, string> = {};
  let lookups = 0;
  for (const c of comps) {
    const key = `${c.address.toLowerCase().replace(/[^a-z0-9]/g, "")}|${c.zip ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    let soldDate = c.soldDate;
    let lat: number | undefined;
    let lng: number | undefined;
    if (lookups < MAX_COMP_LOOKUPS) {
      lookups++;
      if (c.status === "sold" && !soldDate && i.cookCounty) {
        const sale = await cookSale(c.address, c.zip, i.signal).catch(() => undefined);
        // Trust the county date only when its price matches what the portal shows (within 15%) and it's recent.
        if (sale && Math.abs(sale.price - c.price) / c.price <= 0.15 && Date.parse(sale.date) > Date.now() - 3 * 365 * 864e5) soldDate = sale.date;
      }
      const g = await geocode([c.address, c.city, [c.state, c.zip].filter(Boolean).join(" ")].filter(Boolean).join(", "), i.signal).catch(() => undefined);
      lat = g?.lat;
      lng = g?.lng;
    }
    let imageUrl: string | undefined;
    if (c.photoUrl) {
      const k = `cma-photos/${i.reportId}/comp-${createHash("sha1").update(c.photoUrl).digest("hex").slice(0, 16)}`;
      if (await savePhoto(c.photoUrl, k, i.signal)) {
        imageUrl = `storage:${k}`;
        compPhotos[c.photoUrl] = k;
      }
    }
    if (c.status === "sold" && !soldDate) continue; // the engine needs a sale date; it stays in the portal table
    candidates.push({
      site: c.site,
      sourceRecordId: c.mlsNumber,
      sourceUrl: c.url,
      status: c.status,
      address: c.address,
      city: c.city,
      state: c.state,
      zip: c.zip,
      lat,
      lng,
      soldPrice: c.status === "sold" ? c.price : undefined,
      soldDate,
      listPrice: c.status !== "sold" ? c.price : undefined,
      beds: c.beds,
      baths: c.baths,
      sqft: c.sqft,
      imageUrl,
      notes: `From ${SITE_LABEL[c.site]}${c.soldDate ? "" : " (sale date from Cook County records)"}`,
    });
  }
  const undated = comps.filter(c => c.status === "sold").length - candidates.filter(c => c.status === "sold").length;
  if (undated > 0) notes.push(`${undated} portal comparable(s) had no sale date we could confirm, so they're shown for reference only.`);

  const result = {
    addressKey: i.address.trim().replace(/\s+/g, " ").toUpperCase(),
    collectedAt: new Date().toISOString(),
    pages,
    ...(county ? { county } : {}),
    factRows: factRows(pages, county, i.subject),
    photos,
    compPhotos,
    creditsUsed: pages.reduce((s, p) => s + (p.creditsUsed ?? 0), 0) + (discovered?.creditsUsed ?? 0),
    notes,
    ...(discovered ? { discovered: { query: discovered.query, links: discovered.links, others: discovered.others, creditsUsed: discovered.creditsUsed } } : {}),
    candidates,
  };
  logger.info("cma portals collected", { reportId: i.reportId, ok: pages.filter(p => p.ok).map(p => p.site), credits: result.creditsUsed, candidates: candidates.length, photos: photos.length });
  return result;
}
