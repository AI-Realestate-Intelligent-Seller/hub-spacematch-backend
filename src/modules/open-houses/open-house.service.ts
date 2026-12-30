// Open house calendar (was the "Open house calendar" part of convex/marketMe.ts).
// Anyone adds a slot or hosts an open one; whoever added it (or admins/ops) can remove it.
import type { AuthUser } from "../../types/auth.js";
import { badRequest, conflict, forbidden, notFound } from "../../utils/http-error.js";
import { randomString } from "../../utils/id.js";
import { notify } from "../notifications/notification.service.js";
import { listOpenHouseGuests } from "../forms/form.repository.js";
import { listingForOpenHouse, onListingTeam, openHouseListings } from "../listings/listing.service.js";
import { findListingById } from "../listings/listing.repository.js";
import type { OpenHouseRow } from "./open-house.model.js";
import * as repo from "./open-house.repository.js";
import { type AddOpenHouseInput, chicagoDate } from "./open-house.validation.js";
import { can } from "../../shared/permissions.js";

const isStaff = (u: AuthUser) => can(u, "listings.manage");
const emailOf = (u: AuthUser) => u.email.toLowerCase();
const nameOf = (u: AuthUser) => u.name || u.email;

export async function listOpenHouses(actor: AuthUser) {
  const me = emailOf(actor);
  const [slots, listings] = await Promise.all([repo.listFrom(chicagoDate()), openHouseListings(actor)]);
  const teamIds = new Set(listings.map(l => l.id));
  return {
    me,
    isStaff: isStaff(actor),
    listings,
    slots: slots.map(s => {
      const { signinKey: _key, ...slot } = s;
      return { ...slot, mine: s.hostEmail === me, canEdit: isStaff(actor) || s.createdByEmail === me, canSignin: isStaff(actor) || s.hostEmail === me || s.createdByEmail === me || !!s.listingId && teamIds.has(s.listingId) };
    }),
  };
}

// ---------- Guest sign-in (QR + kiosk + live guest list) ----------

/** The host, whoever added it, the listing team, or admins/ops run sign-in. */
async function canRunSignin(s: OpenHouseRow, actor: AuthUser) {
  const me = emailOf(actor);
  if (isStaff(actor) || s.hostEmail === me || s.createdByEmail === me) return true;
  if (!s.listingId) return false;
  const l = await findListingById(s.listingId);
  return !!l && onListingTeam(l, me);
}

const SIGNIN_KEY_LENGTH = 32;

/** The host's sign-in screen: the QR key and the live guest list. */
export async function signinBoard(actor: AuthUser, id: string) {
  const s = await repo.findOpenHouse(id);
  if (!s) throw notFound("That open house was removed.");
  const slot = { _id: s.id, address: s.address, date: s.date, start: s.start, end: s.end, hostName: s.hostName, listingAgent: s.listingAgent };
  if (!(await canRunSignin(s, actor))) return { allowed: false as const, slot };
  const guests = await listOpenHouseGuests(s.id);
  return {
    allowed: true as const,
    slot,
    key: s.signinKey,
    guests: guests.map(g => ({
      _id: g.id,
      at: g.at,
      name: g.name,
      phone: g.phone,
      email: g.email,
      code: g.code,
      via: g.via ?? "qr",
      withAgent: g.answers.agent ?? null,
    })),
  };
}

/** Makes the event's sign-in key the first time (the same key after that, so a printed QR keeps working). */
export async function startSignin(actor: AuthUser, id: string) {
  const s = await repo.findOpenHouse(id);
  if (!s) throw notFound("That open house was removed.");
  if (!(await canRunSignin(s, actor))) throw forbidden("Only the host, the listing agent or the office can run sign-in.");
  if (!s.signinKey) await repo.initializeSignin(id, randomString(SIGNIN_KEY_LENGTH));
  return signinBoard(actor, id);
}

/** For the public sign-in form: the event behind a QR / kiosk key. */
export async function openHouseBySigninKey(key: string) {
  if (!key || key.length > 64) return undefined;
  return repo.findBySigninKey(key);
}

/** A 3-digit code no other guest at this open house has (shown on the guest's "You're signed in" pass). */
export function newCheckCode(taken: Set<string | null>) {
  const start = Math.floor(Math.random() * 900);
  for (let i = 0; i < 900; i++) {
    const code = String(100 + (start + i) % 900);
    if (!taken.has(code)) return code;
  }
  throw conflict("This event has used all 900 guest codes.");
}

export async function addOpenHouse(actor: AuthUser, a: AddOpenHouseInput) {
  let address = a.address ?? "";
  let listingAgent = nameOf(actor);
  if (a.listingId) {
    const l = await listingForOpenHouse(actor, a.listingId);
    if (!l) throw badRequest("That listing was not found. Pick another or type the address.");
    address = l.address;
    listingAgent = l.agentName;
  }
  return repo.insertOpenHouse({
    listingId: a.listingId ?? null,
    address,
    date: a.date,
    start: a.start,
    end: a.end,
    listingAgent,
    ...(a.hostMe ? { hostEmail: emailOf(actor), hostName: nameOf(actor) } : {}),
    notes: a.notes ?? null,
    createdByEmail: emailOf(actor),
  });
}

export async function claimOpenHouse(actor: AuthUser, id: string, claim: boolean) {
  const s = await repo.findOpenHouse(id);
  if (!s) throw notFound("That open house was removed.");
  const me = emailOf(actor);
  if (claim) {
    if (s.hostEmail && s.hostEmail !== me) throw conflict(`${s.hostName} is already hosting this one.`);
    const updated = (await repo.updateOpenHouse(id, { hostEmail: me, hostName: nameOf(actor) }))!;
    // Tell whoever added it (phone/browser notification).
    if (s.createdByEmail !== me) {
      await notify(s.createdByEmail, "team", { title: `${nameOf(actor)} will host your open house`, body: `${s.address} · ${s.date} ${s.start}–${s.end}`, url: "/open-houses" });
    }
    return updated;
  }
  if (s.hostEmail !== me && !isStaff(actor) && s.createdByEmail !== me) throw forbidden("Only the host can give it up.");
  return (await repo.updateOpenHouse(id, { hostEmail: null, hostName: null }))!;
}

export async function removeOpenHouse(actor: AuthUser, id: string) {
  const s = await repo.findOpenHouse(id);
  if (!s) return { ok: true };
  if (!isStaff(actor) && s.createdByEmail !== emailOf(actor)) throw forbidden("Only whoever added it can remove it.");
  await repo.deleteOpenHouse(id);
  return { ok: true };
}

/** Listings that already had an open house (the launch step checks itself off). */
export const heldListingIds = (before: string) => repo.heldListingIds(before);

/** Open houses per listing for the Launch status page; the caller checks access. */
export const openHousesForListings = (listingIds: string[]) => repo.listForListings(listingIds);
