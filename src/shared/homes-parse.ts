// Homes.com emails its member's listings to the reports mailbox ("Your Listing Is Now Live on Homes.com!",
// "…is now a Popular Property!", "Your listing is now a Hot Property!"). Their links are click trackers that end at
// https://www.homes.com/property/<slug>/<propertyId>/. Plain code, no AI. Ported from Viktor's convex/homesParse.ts.
import { addressKey } from "./launch-steps.js";

export type HomesKind = "live" | "popular" | "hot" | "tour" | "other";
export type HomesProperty = { url: string; slug: string; id: string };

export function homesKind(subject: string): HomesKind {
  if (/now live on homes\.com/i.test(subject)) return "live";
  if (/hot property/i.test(subject)) return "hot";
  if (/popular property/i.test(subject)) return "popular";
  if (/3d tour for .+ is now live/i.test(subject)) return "tour";
  return "other";
}

/** Street named in the subject, when Homes.com puts it there. */
export function homesSubjectAddress(subject: string): string | null {
  const m = subject.match(/your listing,\s*(.+?),?\s+is now a (?:popular|hot) property/i) ?? subject.match(/3d tour for\s+(.+?)\s+is now live/i);
  return m ? m[1]!.trim() : null;
}

/** A Homes.com property link without its tracking, with the slug and property id. Null for any other link. */
export function homesProperty(url: string): HomesProperty | null {
  const m = url.trim().match(/^https?:\/\/(?:www\.)?homes\.com\/property\/([a-z0-9-]+)\/([a-z0-9]{6,20})(?:[/?#]|$)/i);
  if (!m) return null;
  const slug = m[1]!.toLowerCase();
  const id = m[2]!.toLowerCase();
  return { url: `https://www.homes.com/property/${slug}/${id}/`, slug, id };
}

const unlisted = (slug: string) => slug.startsWith("unlisted-address");

/** The slug as words ("7949 163rd ct tinley park il unit 58"), or null when Homes.com hides the address. */
export const homesSlugAddress = (slug: string) => (unlisted(slug) ? null : slug.replace(/-/g, " "));

/** "$2,200,000" in the email → 220000000 cents. */
export function homesPriceCents(text: string): number | null {
  const m = text.match(/\$\s?(\d{1,3}(?:,\d{3})+|\d{5,})/);
  return m ? Number(m[1]!.replace(/,/g, "")) * 100 : null;
}

/** Click-tracker links in the email's HTML, in order, each once. */
export function homesClickLinks(html: string): string[] {
  const found = html.match(/https:\/\/click\.email\.homes\.com\/\?qs=[^\s"'<>]+/g) ?? [];
  return [...new Set(found.map(u => u.replace(/&amp;/g, "&")))];
}

const unitOf = (address: string) => address.match(/(?:#|\b(?:unit|apt|apartment|suite|ste)\b)[\s#.]*([a-z0-9]+)/i)?.[1]?.toLowerCase() ?? null;

type Candidate = { address: string; addressKey: string; priceCents: number | null; links: { homes?: string }; homesPage: { propertyId: string } | null };
type EmailFacts = { subjectAddress: string | null; property: HomesProperty | null; priceCents: number | null };

/**
 * Which open listing an email is about: Homes.com property id, then address, then a list price only one listing has.
 * Condo buildings share a street key, so a different unit never matches and two possible units need the price to
 * decide: a wrong match would tell the wrong seller.
 */
export function matchHomesListing<T extends Candidate>(open: T[], e: EmailFacts): { listing: T; how: string } | null {
  const id = e.property?.id;
  const byId = id && open.find(l => l.homesPage?.propertyId === id || homesProperty(l.links.homes ?? "")?.id === id);
  if (byId) return { listing: byId, how: "Homes.com property id" };

  const samePrice = (ls: T[]) => (e.priceCents ? ls.filter(l => l.priceCents === e.priceCents) : []);
  const address = e.subjectAddress ?? (e.property && homesSlugAddress(e.property.slug));
  if (address) {
    const key = addressKey(address);
    const unit = unitOf(address);
    const near = open.filter(l => l.addressKey === key && (!unit || !unitOf(l.address) || unitOf(l.address) === unit));
    const exact = unit ? near.filter(l => unitOf(l.address) === unit) : [];
    const pick = exact.length === 1 ? exact : near.length > 1 ? samePrice(near) : near;
    return pick.length === 1 ? { listing: pick[0]!, how: "address" } : null; // a named address never falls back to price
  }
  const priced = samePrice(open);
  return priced.length === 1 ? { listing: priced[0]!, how: "list price" } : null;
}

/** Fill an empty link, or swap a hidden-address link for the real one. Never replace a link to another property. */
export function betterHomesLink(current: string | undefined, found: HomesProperty | null): string | null {
  if (!found) return null;
  if (!current) return found.url;
  const cur = homesProperty(current);
  return cur?.id === found.id && unlisted(cur.slug) && !unlisted(found.slug) ? found.url : null;
}
