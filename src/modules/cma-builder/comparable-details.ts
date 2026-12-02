import { scrape } from "../../integrations/firecrawl/firecrawl.client.js";
import { portalUrl } from "../property-intelligence/portals/portal.collect.js";
import { PARSERS } from "../property-intelligence/portals/portal.parse.js";
import { type PortalPage, type PortalSite, PORTAL_SITES } from "../property-intelligence/portals/portal.types.js";
import type { CmaComparableRow } from "./cma-builder.model.js";

export type ComparableDetails = {
  site: PortalSite;
  url: string;
  fetchedAt: string;
  soldDate: string;
  soldPrice: number;
  description?: string;
  features: string[];
  listPrice?: number;
  originalListPrice?: number;
  listDate?: string;
  daysOnMarket?: number;
};

function propertyUrl(site: PortalSite, value: string | null) {
  const valid = portalUrl(site, value);
  if (!valid) return null;
  const url = new URL(valid);
  const paths: Record<PortalSite, RegExp> = {
    zillow: /^\/homedetails\/[^/]+\/[0-9]+_zpid\/?$/i,
    redfin: /^\/[A-Z]{2}\/[^/]+\/[^/]+\/home\/[0-9]+\/?$/i,
    realtor: /^\/realestateandhomes-detail\/[^/]+\/?$/i,
  };
  if (url.username || url.password || url.port || !paths[site].test(url.pathname)) return null;
  return `${url.origin}${url.pathname.replace(/\/$/, "")}`;
}

export function comparableListing(comp: Pick<CmaComparableRow, "source" | "sourceUrl">) {
  const site = PORTAL_SITES.find(s => s === comp.source);
  if (!site) return null;
  const url = propertyUrl(site, comp.sourceUrl);
  return url ? { site, url } : null;
}

/** Only use price events from the listing period tied to the exact recorded sale. */
export function detailsFromPage(page: PortalPage, comp: Pick<CmaComparableRow, "soldDate" | "soldPrice">): ComparableDetails | null {
  if (!comp.soldDate || !comp.soldPrice) return null;
  const events = page.history.filter(event => /^\d{4}-\d{2}-\d{2}$/.test(event.date));
  const sold = (event: string) => /^(?:(?:mls\s+)?sold\b|closed\b)/i.test(event);
  const sameSale = events.some(event => sold(event.event) && event.date === comp.soldDate && event.price === comp.soldPrice);
  if (!sameSale) return null;
  const previous = events.filter(e => sold(e.event) && e.date < comp.soldDate!).map(e => e.date).sort().at(-1);
  const cycle = events.filter(e => e.date <= comp.soldDate! && (!previous || e.date > previous))
    .sort((a, b) => a.date.localeCompare(b.date));
  const listedEvent = (event: string) => /^(?:listed(?: for sale)?|new listing|relisted)(?:\s*\([^)]*\))?$/i.test(event);
  const pendingEvent = (event: string) => /^(?:pending(?: sale)?|contingent|under contract)(?:\s*\([^)]*\))?$/i.test(event);
  const listed = cycle.filter(e => listedEvent(e.event)).at(-1);
  const sinceListed = listed ? cycle.filter(e => e.date >= listed.date) : [];
  const pending = sinceListed.find(e => pendingEvent(e.event));
  const lastAsk = sinceListed.filter(e => e.price && (listedEvent(e.event) || /^price (?:changed?|reduced|increased)(?:\s*\([^)]*\))?$/i.test(e.event)) && (!pending || e.date <= pending.date)).at(-1);
  // A portal may log “Listing Removed” on the closing date as a bookkeeping event.
  const restarted = sinceListed.some(e => e.date > listed!.date && e.date < comp.soldDate! && /removed|delist|cancel|withdraw|expired|back on market/i.test(e.event));
  const elapsed = listed && pending ? (Date.parse(pending.date) - Date.parse(listed.date)) / 86_400_000 : undefined;
  const newerListing = events.some(e => e.date > comp.soldDate! && (listedEvent(e.event) || sold(e.event)));
  const facts = newerListing ? {} : page.facts;
  return {
    site: page.site, url: page.url, fetchedAt: page.fetchedAt, soldDate: comp.soldDate, soldPrice: comp.soldPrice,
    description: newerListing ? undefined : page.description,
    features: [
      facts.stories == null ? null : `${facts.stories} stories`,
      facts.basement ? `Basement: ${facts.basement}` : null,
      facts.garageSpaces == null ? null : `${facts.garageSpaces} garage spaces`,
      facts.heating ? `Heating: ${facts.heating}` : null,
      facts.cooling ? `Cooling: ${facts.cooling}` : null,
      facts.construction ? `Construction: ${facts.construction}` : null,
    ].flatMap(value => value ? [value] : []),
    ...(!restarted ? {
      listDate: listed?.date,
      originalListPrice: listed?.price,
      listPrice: lastAsk?.price,
      daysOnMarket: elapsed != null && Number.isInteger(elapsed) && elapsed >= 0 ? elapsed : undefined,
    } : {}),
  };
}

export async function fetchComparableDetails(comp: CmaComparableRow, signal: AbortSignal) {
  const listing = comparableListing(comp);
  if (!listing) return null;
  const scraped = await scrape(listing.url, { proxy: "basic", onlyMainContent: false, maxAge: 3_600_000, timeoutMs: 16_000, signal });
  if (propertyUrl(listing.site, scraped.url) !== listing.url) return null;
  if (scraped.statusCode && scraped.statusCode >= 400) return null;
  const page = PARSERS[listing.site](scraped.markdown, scraped.rawHtml, listing.url);
  return detailsFromPage(page, comp);
}

export function savedComparableDetails(report: import("./cma-builder.model.js").CmaReportRow, comp: CmaComparableRow) {
  const details = report.content.comparableDetails?.[comp.dedupeKey];
  return details && details.soldDate === comp.soldDate && details.soldPrice === comp.soldPrice && details.url === comparableListing(comp)?.url
    ? details
    : null;
}
