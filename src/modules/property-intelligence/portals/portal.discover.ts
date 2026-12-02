// Finds the subject's portal pages with ONE Firecrawl web search (about 2 credits for 10 results), so agents don't
// paste links. Each result is accepted only when its URL is that portal's own home page AND its address slug carries
// the subject's house number, street name and (when present) ZIP. Other sites in the results that show the same
// address (homes.com, compass, brokerages...) are kept as reference links; they are not fetched.
import { search, type SearchResult } from "../../../integrations/firecrawl/firecrawl.client.js";
import { splitAddr } from "./portal.parse.js";
import { PORTAL_SITES, type PortalSite } from "./portal.types.js";

const HOME_PAGE: Record<PortalSite, { host: RegExp; path: RegExp }> = {
  zillow: { host: /(^|\.)zillow\.com$/, path: /^\/homedetails\/[^/]+\/\d+_zpid\/?$/i },
  redfin: { host: /(^|\.)redfin\.com$/, path: /^\/[a-z]{2}\/[^/]+\/[^/]+\/(unit-[^/]+\/)?home\/\d+\/?$/i },
  realtor: { host: /(^|\.)realtor\.com$/, path: /^\/realestateandhomes-detail\/[^/]+\/?$/i },
};
const DIRECTIONS = new Set(["n", "s", "e", "w", "ne", "nw", "se", "sw", "north", "south", "east", "west"]);

export type AddressParts = { number: string; street: string; zip?: string; city?: string; state?: string; oneLine: string };

export function addressParts(full: string): AddressParts | undefined {
  const a = splitAddr(full);
  const words = (a.address ?? "").toLowerCase().replace(/[#.,]/g, " ").split(/\s+/).filter(Boolean);
  const number = words[0]?.match(/^\d+[a-z]?$/) ? words[0] : undefined;
  const street = words.slice(1).find(w => !DIRECTIONS.has(w) && /[a-z]/.test(w));
  if (!number || !street) return undefined;
  return { number, street, zip: a.zip, city: a.city, state: a.state, oneLine: full };
}

/** The URL's path names this address: house number first in a slug, the street word in it, and no other ZIP. */
export function sameAddress(url: URL, a: AddressParts): boolean {
  const path = decodeURIComponent(url.pathname).toLowerCase();
  const slugs = path.split("/").filter(Boolean);
  const slug = slugs.find(s => new RegExp(`^${a.number}[-_+ ]`).test(s) || new RegExp(`[-_/]${a.number}[-_+ ]`).test(`/${s}`));
  if (!slug) return false;
  if (!new RegExp(`(^|[-_+ ])${a.street}([-_+ ]|$)`).test(path.replace(/\//g, "-"))) return false;
  const zips = path.match(/(?<!\d)\d{5}(?!\d)/g)?.filter(z => z !== a.number) ?? [];
  return !a.zip || zips.length === 0 || zips.includes(a.zip);
}

/** Which portal's home page this result is for this address, if any. */
export function matchPortal(raw: string, a: AddressParts): PortalSite | undefined {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return undefined;
  }
  if (u.protocol !== "https:") return undefined;
  const site = PORTAL_SITES.find(s => HOME_PAGE[s].host.test(u.hostname) && HOME_PAGE[s].path.test(u.pathname));
  return site && sameAddress(u, a) ? site : undefined;
}

export type Discovery = {
  query: string;
  links: Partial<Record<PortalSite, string>>;
  /** Other pages for the same address (reference only, not fetched). */
  others: { url: string; title?: string; host: string }[];
  creditsUsed: number;
  error?: string;
};

export function pickResults(results: SearchResult[], a: AddressParts): Pick<Discovery, "links" | "others"> {
  const links: Partial<Record<PortalSite, string>> = {};
  const others: Discovery["others"] = [];
  const seenHosts = new Set<string>();
  for (const r of results) {
    const site = matchPortal(r.url, a);
    if (site) {
      links[site] ??= new URL(r.url).toString();
      continue;
    }
    try {
      const u = new URL(r.url);
      const host = u.hostname.replace(/^www\./, "");
      if (u.protocol !== "https:" || PORTAL_SITES.some(s => HOME_PAGE[s].host.test(u.hostname)) || seenHosts.has(host)) continue;
      if (!sameAddress(u, a)) continue;
      seenHosts.add(host);
      others.push({ url: u.toString(), host, ...(r.title ? { title: r.title.slice(0, 160) } : {}) });
    } catch {
      // not a URL
    }
  }
  return { links, others: others.slice(0, 8) };
}

export async function discoverPortalLinks(address: string, signal: AbortSignal, run: typeof search = search): Promise<Discovery | undefined> {
  const a = addressParts(address);
  if (!a) return undefined;
  const street = splitAddr(address).address ?? address;
  const query = [`"${street}"`, a.city, [a.state, a.zip].filter(Boolean).join(" ")].filter(Boolean).join(" ");
  try {
    const r = await run(query, { limit: 10, signal });
    return { query, ...pickResults(r.results, a), creditsUsed: r.creditsUsed ?? 0 };
  } catch (e) {
    if (signal.aborted) throw e;
    return { query, links: {}, others: [], creditsUsed: 0, error: String((e as Error).message ?? e).slice(0, 200) };
  }
}
