// The rules for Lofty buyers and past clients, ported from Viktor's dailyClientDefs.ts. Pure functions.
import type { LoftyMember } from "../../integrations/lofty/lofty.client.js";
import { chicagoDay } from "../../shared/chicago.js";

/** A Lofty lead or transaction as it arrives: nothing about its shape is trusted. */
// biome-ignore lint/suspicious/noExplicitAny: outside data, checked field by field below
export type Raw = Record<string, any>;
export type BuyerPlace = { city?: string; zip?: string; neighborhood?: string; state?: string };
export type Buyer = { leadId: string; name: string; min?: number; max?: number; beds?: number; baths?: number; types: string[]; locations: BuyerPlace[] };
type Closing = { day: string; address?: string; type?: string };
export type PastClient = { leadId: string; name: string; birthday?: string; closed: Closing[]; lastTouch?: number };
export type ClientStats = { leads: number; buyers: number; buyersWithArea: number; buyersWithPrice: number; usableBuyers: number; pastClients: number };
export type ClientSnapshot = { buyers: Buyer[]; pastClients: PastClient[]; stats: ClientStats };
export type PastPick = { leadId: string; name: string; why: string; text: string; reason: "birthday" | "anniversary" | "checkin" };
export type Touches = Record<string, { lastDoneAt?: number; lastShownAt?: number }>;

export const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const only = <T>(list: T[]) => (list.length === 1 ? list[0] : undefined);
const phone10 = (s: unknown) => String(s ?? "").replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");

/** Email, else full name, else phone, and only if exactly one member matches: a wrong match would show someone else's clients. */
export function matchOneMember(members: LoftyMember[], agent: { email: string; name: string; phone?: string | null }): LoftyMember | undefined {
  const byEmail = members.filter(m => (m.email ?? "").toLowerCase() === agent.email.toLowerCase());
  if (byEmail.length) return only(byEmail);
  const name = norm(agent.name);
  const byName = name ? members.filter(m => norm(`${m.firstName ?? ""} ${m.lastName ?? ""}`) === name) : [];
  if (byName.length) return only(byName);
  const phone = phone10(agent.phone);
  return phone.length === 10 ? only(members.filter(m => phone10(m.phoneNumber) === phone)) : undefined;
}

const positive = (n: unknown) => (Number.isFinite(Number(n)) && Number(n) > 0 ? Number(n) : undefined);
const text = (s: unknown) => String(s ?? "").trim() || undefined;
const leadName = (l: Raw) => `${l.firstName ?? ""} ${l.lastName ?? ""}`.trim() || "Your client";
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);

/** False for anyone who asked not to be contacted, and for deleted or dead leads. */
export function contactable(l: Raw) {
  return !l.cannotText && !l.cannotCall && !l.cannotEmail && !l.unsubscription && !l.deleted && !l.deletedFlag
    && !/deleted|lost|bad info|dnc/i.test(l.stage ?? "") && Number(l.stageId) !== -2;
}

/** "1980-12-19", "Dec 19, 1980" or a timestamp → YYYY-MM-DD. Impossible dates are dropped, never rolled over. */
export function calendarDate(raw: unknown): string | undefined {
  if (typeof raw === "number") return Number.isFinite(raw) && raw > 0 ? chicagoDay(raw) : undefined;
  const s = String(raw ?? "").trim();
  let day = s.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
  const words = s.match(/^[A-Za-z]{3,9} (\d{1,2}), \d{4}$/);
  if (!day && words) {
    const ms = Date.parse(`${s} 12:00:00 GMT`);
    if (!Number.isFinite(ms)) return undefined;
    day = new Date(ms).toISOString().slice(0, 10);
    if (Number(words[1]) !== Number(day.slice(8))) return undefined;
  }
  if (!day) return undefined;
  const ms = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === day ? day : undefined;
}

export function toBuyer(l: Raw): Buyer | null {
  if (!contactable(l) || norm(l.stage) === "closed" || !list(l.leadTypes).map(Number).includes(2)) return null;
  const i: Raw = l.leadInquiry ?? {};
  // Only Lofty's own area fields: the free-text description is never guessed into an area.
  const locations = (list(i.locations) as Raw[])
    .map(x => ({ city: text(x.city), zip: String(x.zipCode ?? "").match(/^(\d{5})(-\d{4})?$/)?.[1], neighborhood: text(x.neighborhood), state: text(x.stateCode) }))
    .filter(x => x.city || x.zip || x.neighborhood);
  return {
    leadId: String(l.leadId), name: leadName(l), min: positive(i.priceMin), max: positive(i.priceMax),
    beds: positive(i.bedroomsMin), baths: positive(i.bathroomsMin), types: list(i.propertyType).map(String).filter(x => x.trim()), locations,
  };
}

export const usableBuyer = (b: Buyer) => b.locations.length > 0 && !!(b.min || b.max) && !(b.min && b.max && b.min > b.max);

export function buildSnapshot(leads: Raw[], transactions: Raw[], loftyUserId: number, today = chicagoDay()): ClientSnapshot {
  const own = leads.filter(l => Number(l.assignedUserId) === loftyUserId); // co-agents' leads come back too
  const buyers = own.map(toBuyer).filter((b): b is Buyer => !!b);
  const closings = new Map<string, Closing[]>();
  const closedLeads = new Set<string>();
  for (const t of transactions) {
    if (norm(t.transactionStatus) !== "closed") continue;
    const id = String(t.leadId);
    closedLeads.add(id);
    const day = calendarDate(t.closeDate);
    if (day && day <= today) closings.set(id, [...(closings.get(id) ?? []), { day, address: text(t.transactionName), type: text(t.transactionType) }]);
  }
  const pastClients = own.filter(l => contactable(l) && (norm(l.stage) === "closed" || closedLeads.has(String(l.leadId)))).map((l): PastClient => {
    const birthday = calendarDate(l.birthday);
    const touch = Date.parse(String(l.lastTouch ?? "").replace(/GMT$/, "Z"));
    return {
      leadId: String(l.leadId), name: leadName(l), birthday: birthday && birthday <= today ? birthday : undefined,
      closed: closings.get(String(l.leadId)) ?? [], lastTouch: Number.isFinite(touch) ? touch : undefined,
    };
  });
  const usable = buyers.filter(usableBuyer);
  return {
    buyers: usable, pastClients,
    stats: {
      leads: own.length, buyers: buyers.length, buyersWithArea: buyers.filter(b => b.locations.length).length,
      buyersWithPrice: buyers.filter(b => b.min || b.max).length, usableBuyers: usable.length, pastClients: pastClients.length,
    },
  };
}

/** Today's 3: birthdays, then closing anniversaries, then whoever has waited longest. */
export function pickPastClients(clients: PastClient[], day: string, touches: Touches = {}): PastPick[] {
  const md = day.slice(5);
  return clients
    .map(p => {
      const first = p.name.split(" ")[0];
      const base = { leadId: p.leadId, name: p.name };
      const anniversary = p.closed.filter(c => c.day.slice(5) === md && c.day < day).sort((a, b) => b.day.localeCompare(a.day))[0];
      let rank = 2;
      let pick: PastPick = { ...base, reason: "checkin", why: "Past client. Time to check in", text: `Hi ${first}, I was thinking of you and wanted to check in. How have you been? If any home or real estate questions come up, I'm here to help.` };
      if (p.birthday?.slice(5) === md) {
        rank = 0;
        pick = { ...base, reason: "birthday", why: "Birthday today", text: `Happy birthday, ${first}! Wishing you a wonderful day and a great year ahead.` };
      } else if (anniversary) {
        rank = 1;
        const n = Number(day.slice(0, 4)) - Number(anniversary.day.slice(0, 4));
        const years = `${n} ${n === 1 ? "year" : "years"}`;
        const did = anniversary.type === "Purchase" ? "Bought" : anniversary.type === "Listing" ? "Sold" : "Closed on";
        pick = {
          ...base, reason: "anniversary", why: `${did} ${anniversary.address ?? "their home"} ${years} ago today`,
          text: `Hi ${first}, it's been ${years} since we closed${anniversary.address ? ` on ${anniversary.address}` : ""}! Hope you're doing well. Anything I can help you with this year?`,
        };
      }
      const t = touches[p.leadId];
      return { pick, rank, touched: Math.max(p.lastTouch ?? 0, t?.lastDoneAt ?? 0, t?.lastShownAt ?? 0) };
    })
    .sort((a, b) => a.rank - b.rank || a.touched - b.touched || a.pick.leadId.localeCompare(b.pick.leadId))
    .slice(0, 3)
    .map(r => r.pick);
}
