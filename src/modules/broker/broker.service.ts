// Brokerage: a broker (role "broker") and the agents working under them (users.brokerId, brokerStatus).
// An agent who picks a broker is "pending" until the broker approves; an agent a broker (or an admin) invites
// joins "active". Brokers see their team's numbers and their agents' listings (view only). Admins/ops can open any
// broker's dashboard by passing brokerId.
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { getOrm } from "../../db/client.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, conflict, forbidden, HttpError, notFound } from "../../utils/http-error.js";
import { cmaReports } from "../cma-builder/cma-builder.model.js";
import { deskLeads } from "../desk/desk.model.js";
import { listingEvents, listingMetrics, listings } from "../listings/listing.model.js";
import { trackedLeads } from "../new-leads/new-leads.model.js";
import { nextStep } from "../new-leads/new-leads.rules.js";
import * as access from "../users/access-link.service.js";
import type { UserRow } from "../users/user.model.js";
import * as users from "../users/user.repository.js";
import { buildDashboard } from "./broker.stats.js";

const DAY = 86_400_000;
const isStaff = (u: AuthUser) => u.role === "admin" || u.role === "ops";

/** The broker whose brokerage this request is about. */
async function brokerFor(actor: AuthUser, brokerId?: string): Promise<UserRow> {
  const id = actor.role === "broker" ? actor.id : isStaff(actor) ? brokerId : undefined;
  if (!id) throw actor.role === "broker" || isStaff(actor) ? badRequest("Pick a broker.") : forbidden("The brokerage dashboard is for brokers.");
  const b = await users.findUserById(id);
  if (!b || b.role !== "broker") throw notFound("Broker not found.");
  return b;
}

async function teamOf(broker: UserRow) {
  const all = await users.listUsers({ status: "active" });
  const mine = all.filter(u => u.brokerId === broker.id && u.role === "agent");
  return { active: mine.filter(u => u.brokerStatus === "active"), pending: mine.filter(u => u.brokerStatus === "pending") };
}

const person = (u: UserRow) => ({
  id: u.id, name: u.name, email: u.email, phone: u.phone, title: u.title, licenseNo: u.licenseNo, photoKey: u.photoKey,
  lastLoginAt: u.lastLoginAt, onboardedAt: u.onboardedAt, createdAt: u.createdAt, brokerStatus: u.brokerStatus,
});

/** True when `actor` is the active broker of the agent with this email (listing pages, view only). */
export async function isBrokerOf(actor: AuthUser, agentEmail: string) {
  if (actor.role !== "broker") return false;
  const agent = await users.findUserByEmail(agentEmail);
  return !!agent && agent.brokerId === actor.id && agent.brokerStatus === "active" && agent.status === "active";
}

/** The broker's agent with this id (active), or 404. The broker themself counts too (their own listings). */
async function teamMember(broker: UserRow, agentId: string) {
  if (agentId === broker.id) return broker;
  const a = await users.findUserById(agentId);
  if (!a || a.brokerId !== broker.id || a.brokerStatus !== "active") throw notFound("Agent not found in your brokerage.");
  return a;
}

export async function overview(actor: AuthUser, brokerId?: string) {
  const broker = await brokerFor(actor, brokerId);
  const { active, pending } = await teamOf(broker);
  const emails = active.map(a => a.email);
  const rows = emails.length ? await getOrm().select({ agentEmail: listings.agentEmail, status: listings.status }).from(listings).where(inArray(listings.agentEmail, emails)) : [];
  return {
    broker: { id: broker.id, name: broker.name, email: broker.email, brokerageName: broker.brokerageName, brokeragePhone: broker.brokeragePhone },
    agents: active
      .map(a => ({ ...person(a), listings: rows.filter(r => r.agentEmail === a.email).length, liveListings: rows.filter(r => r.agentEmail === a.email && ["Coming soon", "Active", "Under contract"].includes(r.status)).length }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    pending: pending.map(person),
  };
}

export async function dashboard(actor: AuthUser, q: { brokerId?: string; agentId?: string; days: number }) {
  const broker = await brokerFor(actor, q.brokerId);
  const { active, pending } = await teamOf(broker);
  const team = [broker, ...active];
  const picked = q.agentId ? [await teamMember(broker, q.agentId)] : team;
  const emails = picked.map(a => a.email);
  const names = new Map(picked.map(a => [a.name.trim().toLowerCase(), a.email]));
  const now = Date.now();
  const since = new Date(now - Math.max(q.days, 35) * DAY - 14 * DAY);
  const db = getOrm();

  const ls = await db.select().from(listings).where(inArray(listings.agentEmail, emails));
  const ids = ls.map(l => l.id);
  const [ev, cm, mt, tl, dl] = await Promise.all([
    ids.length ? db.select().from(listingEvents).where(and(inArray(listingEvents.listingId, ids), gte(listingEvents.createdAt, since))) : [],
    ids.length ? db.select({ listingId: cmaReports.listingId, createdAt: cmaReports.createdAt }).from(cmaReports).where(and(inArray(cmaReports.listingId, ids), gte(cmaReports.createdAt, since))) : [],
    ids.length ? db.select().from(listingMetrics).where(inArray(listingMetrics.listingId, ids)) : [],
    db.select().from(trackedLeads).where(gte(trackedLeads.createdAt, since)),
    db.select().from(deskLeads).where(and(inArray(deskLeads.agentEmail, emails), gte(deskLeads.createdAt, since))),
  ]);

  const leads = [
    ...tl.flatMap(l => {
      const email = names.get((l.agentName ?? "").trim().toLowerCase());
      if (!email) return [];
      const step = nextStep({ ...l, createdAt: l.createdAt.getTime() }, now);
      return [{ agentEmail: email, source: l.source, at: l.createdAt.getTime(), urgent: step.tone === "red" }];
    }),
    ...dl.map(l => ({ agentEmail: l.agentEmail!, source: l.data.source, at: l.createdAt.getTime(), urgent: l.stage === "to_vet" })),
  ];

  const data = buildDashboard({
    now,
    days: q.days,
    agents: picked.map(a => ({ id: a.id, name: a.name, email: a.email, lastLoginAt: a.lastLoginAt?.getTime() ?? null, onboarded: !!a.onboardedAt })),
    pendingRequests: q.agentId ? 0 : pending.length,
    listings: ls.map(l => ({ id: l.id, address: l.address, agentEmail: l.agentEmail, status: l.status, priceCents: l.priceCents, liveDate: l.liveDate, createdAt: l.createdAt.getTime(), updatedAt: l.updatedAt.getTime() })),
    events: ev.filter(e => e.status !== "hidden").map(e => ({ listingId: e.listingId, kind: e.kind, title: e.title, at: e.createdAt.getTime() })),
    leads,
    cmas: cm.map(c => ({ listingId: c.listingId, at: c.createdAt.getTime() })),
    metrics: mt.map(m => ({ listingId: m.listingId, weekOf: m.weekOf, zillowViews: m.zillowViews })),
  });
  return { ...data, team: team.map(a => ({ id: a.id, name: a.id === broker.id ? `${a.name} (broker)` : a.name })) };
}

/** One agent: profile, their listings and recent leads. */
export async function agentDetail(actor: AuthUser, agentId: string, brokerId?: string) {
  const broker = await brokerFor(actor, brokerId);
  const a = await teamMember(broker, agentId);
  const since = new Date(Date.now() - 30 * DAY);
  const db = getOrm();
  const [ls, tl, dl] = await Promise.all([
    db.select().from(listings).where(eq(listings.agentEmail, a.email)).orderBy(desc(listings.createdAt)),
    db.select().from(trackedLeads).where(gte(trackedLeads.createdAt, since)),
    db.select().from(deskLeads).where(and(eq(deskLeads.agentEmail, a.email), gte(deskLeads.createdAt, since))),
  ]);
  const name = a.name.trim().toLowerCase();
  const now = Date.now();
  return {
    agent: person(a),
    listings: ls.map(l => ({ id: l.id, address: l.address, status: l.status, priceCents: l.priceCents, liveDate: l.liveDate, photoUrl: l.photoUrl, sellerName: l.sellerName, updatedAt: l.updatedAt })),
    leads: [
      ...tl.filter(l => (l.agentName ?? "").trim().toLowerCase() === name).map(l => ({ id: l.id, origin: "lofty", name: l.name, source: l.source, at: l.createdAt.getTime(), status: nextStep({ ...l, createdAt: l.createdAt.getTime() }, now).title })),
      ...dl.map(l => ({ id: l.id, origin: "desk", name: l.data.name, source: l.data.source, at: l.createdAt.getTime(), status: l.stage })),
    ].sort((x, y) => y.at - x.at),
  };
}

/** Every listing of the team (filter by agent / status). */
export async function teamListings(actor: AuthUser, q: { brokerId?: string; agentId?: string; status?: string }) {
  const broker = await brokerFor(actor, q.brokerId);
  const { active } = await teamOf(broker);
  const team = q.agentId ? [await teamMember(broker, q.agentId)] : [broker, ...active];
  const byEmail = new Map(team.map(a => [a.email, a]));
  const rows = await getOrm().select().from(listings).where(inArray(listings.agentEmail, [...byEmail.keys()])).orderBy(desc(listings.updatedAt));
  return {
    rows: rows
      .filter(l => !q.status || l.status === q.status)
      .map(l => ({
        id: l.id, address: l.address, status: l.status, priceCents: l.priceCents, liveDate: l.liveDate, photoUrl: l.photoUrl,
        agentId: byEmail.get(l.agentEmail)?.id, agentName: l.agentName, sellerName: l.sellerName, updatedAt: l.updatedAt,
      })),
  };
}

async function pendingOrActive(broker: UserRow, agentId: string) {
  const a = await users.findUserById(agentId);
  if (!a || a.brokerId !== broker.id || !a.brokerStatus) throw notFound("Agent not found in your brokerage.");
  return a;
}

export async function approve(actor: AuthUser, agentId: string, brokerId?: string) {
  const broker = await brokerFor(actor, brokerId);
  const a = await pendingOrActive(broker, agentId);
  await users.updateUser(a.id, { brokerStatus: "active", brokerageName: a.brokerageName ?? broker.brokerageName, brokeragePhone: a.brokeragePhone ?? broker.brokeragePhone });
  return { ok: true as const };
}

/** Decline a request, or take an agent out of the brokerage. Their listings stay theirs. */
export async function removeAgent(actor: AuthUser, agentId: string, brokerId?: string) {
  const broker = await brokerFor(actor, brokerId);
  const a = await pendingOrActive(broker, agentId);
  await users.updateUser(a.id, { brokerId: null, brokerStatus: null });
  return { ok: true as const };
}

/** Invite a new agent: they join the Hub under this broker. */
export async function inviteAgent(actor: AuthUser, input: { email: string; name?: string; note?: string; brokerId?: string }) {
  const broker = await brokerFor(actor, input.brokerId);
  if (broker.status !== "active") throw badRequest("This broker's account isn't active.");
  const existing = await users.findUserByEmail(input.email);
  if (existing?.brokerId === broker.id && existing.brokerStatus === "active") throw conflict(`${existing.name} is already in your brokerage.`);
  try {
    return await access.invite(actor, { email: input.email, role: "agent", name: input.name, note: input.note, brokerId: broker.id });
  } catch (e) {
    if (e instanceof HttpError && e.status === 409 && existing) {
      throw conflict(`${existing.name} already has a Hub account. Ask them to choose your brokerage in Settings › Profile, then approve the request here.`);
    }
    throw e;
  }
}

/** The broker's own brokerage details (shown to agents who pick them). */
export async function updateBrokerage(actor: AuthUser, input: { brokerageName?: string | null; brokeragePhone?: string | null; brokerId?: string }) {
  const broker = await brokerFor(actor, input.brokerId);
  const row = await users.updateUser(broker.id, { brokerageName: input.brokerageName ?? broker.brokerageName, brokeragePhone: input.brokeragePhone ?? broker.brokeragePhone });
  return { brokerageName: row?.brokerageName ?? null, brokeragePhone: row?.brokeragePhone ?? null };
}
