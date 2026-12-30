// "Hand deliver" on a listing (Viktor's free launch package): cards for the nearest homes that the agent prints and
// walks over. Nothing is mailed or charged. Each set is a mailing with a listing_id, so every card has its own QR code
// and replies reach the agent's inbox like any other postcard. Homes come from Cook County's public records.
import { and, asc, eq, sql } from "drizzle-orm";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, conflict, HttpError, notFound } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import type { ListingRow } from "../listings/listing.model.js";
import * as listings from "../listings/listing.service.js";
import { geocode } from "../property-intelligence/portals/portal.county.js";
import { marketKey } from "../seller-lists/seller-list.rank.js";
import { ownersOf, parcelsNear } from "../seller-lists/sources/cook-county.js";
import { findActiveUserByEmail } from "../users/user.service.js";
import { hasUnit, miles, type NearHome, pickHomes, type Point, walkingOrder } from "./hand-deliver.rules.js";
import { homeFromListed } from "./mail-order.service.js";
import { type MailCampaign, mailCampaigns, mailHouseholds } from "./mailer.model.js";
import * as repo from "./mailer.repository.js";

export const HAND_DESIGNS = ["justlisted", "value", "market"] as const;
export type HandDesign = (typeof HAND_DESIGNS)[number];
export const HAND_COUNTS = [50, 100, 200] as const;

const street = (address: string) => address.split(",")[0]!.trim();
const zipOf = (address: string) => address.match(/\b(\d{5})(?:-\d{4})?\s*$/)?.[1] ?? "";
/** A "Just listed" card is public advertising, so only a home that is live (and not private in MLS) can have one. */
const isPublic = (l: ListingRow) => l.status === "Active" && l.mlsStatus !== "Private";

const present = (c: MailCampaign) => ({
  id: c.id, design: c.design, homes: c.households, miles: c.handMiles, printedAt: c.printedAt, scans: c.scans, replies: c.leads, createdAt: c.createdAt,
});

export async function list(actor: AuthUser, listingId: string) {
  const l = await listings.ownedListing(actor, listingId);
  const sets = await getOrm().select().from(mailCampaigns).where(eq(mailCampaigns.listingId, l.id)).orderBy(asc(mailCampaigns.createdAt));
  return { sets: sets.map(present), canJustListed: isPublic(l), condo: hasUnit(l.address) };
}

async function setOf(actor: AuthUser, listingId: string, setId: string) {
  const l = await listings.ownedListing(actor, listingId);
  const c = await repo.getCampaign(setId);
  if (!c || c.listingId !== l.id) throw notFound("Those cards weren't found.");
  return { l, c };
}

/** Nearest first. The search widens until there are enough homes, up to a mile away. */
async function nearest(l: ListingRow, center: Point, a: { count: number; condos: boolean }, signal: AbortSignal): Promise<NearHome[]> {
  const live = await listings.openListings();
  const skip = new Set([l, ...live].map(x => marketKey(street(x.address), zipOf(x.address))).filter(Boolean));
  let picked: NearHome[] = [];
  for (const radius of [0.35, 1]) {
    const parcels = (await parcelsNear(center, radius, a.condos, signal))
      .map(p => ({ p, d: miles(center, p) })).filter(x => x.d <= radius).sort((x, y) => x.d - y.d).map(x => x.p);
    const homes: NearHome[] = [];
    for (let i = 0; i < parcels.length && picked.length < a.count; i += 600) {
      const batch = parcels.slice(i, i + 600);
      const owners = await ownersOf(batch, signal);
      for (const p of batch) {
        const o = owners.get(p.pin);
        if (o) homes.push({ ...o, lat: p.lat, lng: p.lng });
      }
      picked = pickHomes(homes, { ...a, skip });
    }
    if (picked.length >= a.count) break;
  }
  return picked;
}

export async function create(actor: AuthUser, listingId: string, a: { design: HandDesign; count: number; condos: boolean }) {
  const l = await listings.ownedListing(actor, listingId);
  if (a.design === "justlisted" && !isPublic(l)) throw badRequest("“Just listed” cards are for homes that are Active and not private in MLS. Pick another card for now.");
  const taken = () => conflict("This listing already has a set with this card. Print that one, or delete it first.");
  const [old] = await getOrm().select({ id: mailCampaigns.id }).from(mailCampaigns).where(and(eq(mailCampaigns.listingId, l.id), eq(mailCampaigns.design, a.design)));
  if (old) throw taken();

  const signal = AbortSignal.timeout(100_000);
  const oneLine = `${street(l.address).replace(/\s*(#|\b(unit|apt|apartment|suite|ste)\b).*$/i, "")}, ${l.address.split(",").slice(1).join(",").trim()}`;
  let center: Point | undefined;
  let homes: NearHome[];
  try {
    center = await geocode(oneLine, signal);
    if (!center) throw badRequest("We couldn't find this address on the map. Check the address, city and ZIP in Details.");
    homes = await nearest(l, center, a, signal);
  } catch (e) {
    if (e instanceof HttpError) throw e;
    logger.warn("hand deliver: public records failed", { listingId: l.id, error: String(e).slice(0, 200) });
    throw new HttpError(502, "records_unavailable", "The public records didn't answer. Please try again in a minute.");
  }
  if (homes.length < 5) throw badRequest(a.condos ? "We found almost no owner-occupied homes near this address. This works in Cook County only." : "We found almost no houses near this address. Turn on condos and townhomes, or check that the home is in Cook County.");

  const { route, miles: total } = walkingOrder(homes, center);
  const c = await repo.insertCampaign({
    listingId: l.id, name: `${street(l.address)} · hand deliver`.slice(0, 80), design: a.design,
    agentEmail: l.agentEmail, agentName: l.agentName, createdByEmail: actor.email.toLowerCase(), handMiles: total,
  }).catch(e => { // two people pressed it at once
    throw /mail_campaigns_listing_design_idx/.test(`${e} ${(e as Error).cause ?? ""}`) ? taken() : e;
  });
  try {
    // The card goes to the door, so it carries the home's own address.
    await repo.addHomes(c.id, route.map((h, i) => ({
      ...homeFromListed({ ...h, mailAddress: h.propAddress, mailCity: h.propCity, mailState: "IL", mailZip: h.propZip }), stop: i + 1,
    })));
  } catch (e) {
    await getOrm().delete(mailCampaigns).where(eq(mailCampaigns.id, c.id));
    throw e;
  }
  logger.info("hand deliver set made", { listingId: l.id, homes: route.length, miles: total });
  return present({ ...c, households: route.length });
}

/** Everything the browser needs to build the print file and the route sheet. */
export async function printData(actor: AuthUser, listingId: string, setId: string) {
  const { l, c } = await setOf(actor, listingId, setId);
  if (c.design === "justlisted" && !isPublic(l)) throw badRequest("This home isn't Active any more, so “Just listed” cards can't be printed.");
  const [homes, agent] = await Promise.all([
    getOrm().select().from(mailHouseholds).where(eq(mailHouseholds.campaignId, c.id)).orderBy(asc(mailHouseholds.stop)),
    findActiveUserByEmail(c.agentEmail),
  ]);
  return {
    set: present(c),
    baseUrl: `${config.appUrl}/v/`,
    agent: { name: agent?.name ?? c.agentName, email: c.agentEmail, phone: agent?.phone ?? "(773) 985-7153" },
    listing: { address: l.address, priceCents: l.priceCents, photoUrl: l.photoUrl },
    homes: homes.map(({ code, nameLine, who, mailAddr, mailCity, mailState, mailZip, propAddr, propShort, stop }) => ({ code, nameLine, who, mailAddr, mailCity, mailState, mailZip, propAddr, propShort, stop })),
  };
}

export async function markPrinted(actor: AuthUser, listingId: string, setId: string) {
  const { c } = await setOf(actor, listingId, setId);
  await repo.updateCampaign(c.id, { printedAt: c.printedAt ?? new Date() });
  return { ok: true };
}

export async function remove(actor: AuthUser, listingId: string, setId: string) {
  const { c } = await setOf(actor, listingId, setId);
  const gone = await getOrm().delete(mailCampaigns).where(and(eq(mailCampaigns.id, c.id), sql`${mailCampaigns.scans} = 0 and ${mailCampaigns.leads} = 0`)).returning({ id: mailCampaigns.id });
  if (!gone.length) throw conflict("People have already scanned these cards, so they can't be deleted.");
  return { ok: true };
}
