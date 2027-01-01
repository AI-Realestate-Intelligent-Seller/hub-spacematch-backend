// MRED MLS (connectMLS) through MLS Grid, read-only.
// - The access token: an admin pastes it in Admin › Settings › MRED MLS (sealed in settings, never in a chat);
//   without one, MLS_GRID_TOKEN from the server settings. Until there is one, every lookup says MRED isn't connected.
// - Listing details: asked of MLS Grid live, by MLS number.
// - Closed sales: MLS Grid can't search by agent, so the "mred.sync" job keeps a copy of MRED's closed sales
//   (mls_closed_sales): the whole history first, a chunk per run, then the night's changes. Counted by the agent's
//   MRED agent ID (Team roster).
import { and, desc, eq, gte, ilike, inArray, isNull, lte, not, or, sql } from "drizzle-orm";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { checkToken, closedSales, listingById, MlsGridError, type MlsRecord } from "../../integrations/mls-grid/mls-grid.client.js";
import { chicagoDay, nextChicagoHour } from "../../shared/chicago.js";
import { can } from "../../shared/permissions.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, forbidden, notFound, serviceUnavailable } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import { open, seal } from "../../utils/secret-box.js";
import { enqueue, enqueueUnique } from "../jobs/job.service.js";
import { getSetting, setSetting } from "../settings/setting.service.js";
import { users } from "../users/user.model.js";
import * as userRepo from "../users/user.repository.js";
import { agentId, listingDetails, mlsNumber, NOT_CONNECTED, type Period, periodRange, saleRow } from "./mred.defs.js";
import { mlsClosedSales, type NewMlsClosedSale } from "./mred.model.js";

export const JOB_MRED_SYNC = "mred.sync";
const SETTING = "mred.connection";
const SYNC_SETTING = "mred.sync";
const PURPOSE = "mred-token";
const CHUNK_MS = 40_000;
const db = () => getOrm();
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

/** Admins, ops and agents: MRED data is licensed to the brokerage's own people (not guests or outside brokers). */
const mayUse = (u: AuthUser) => u.role === "admin" || u.role === "ops" || u.role === "agent";
const mustUse = (u: AuthUser) => { if (!mayUse(u)) throw forbidden("MRED lookups are for SpaceMatch agents and staff."); };
const mustAdmin = (u: AuthUser) => { if (u.role !== "admin") throw forbidden("Only admins can change the MRED connection."); };

// ---------- the token ----------

type Saved = { sealed?: string; keyHint?: string; savedBy?: string; savedAt?: number; off?: boolean; checkedAt?: number; problem?: string };
type SyncState = { cursor?: string; caughtUp?: boolean; lastRunAt?: number; lastError?: string };

const saved = () => getSetting<Saved>(SETTING, {});
const syncState = () => getSetting<SyncState>(SYNC_SETTING, {});

async function active(): Promise<{ token: string; source: "settings" | "env" } | null> {
  const s = await saved();
  if (s.off) return null;
  if (s.sealed) {
    try {
      return { token: open(s.sealed, PURPOSE), source: "settings" };
    } catch {
      logger.warn("mred: the saved MRED token can't be read (AUTH_SECRET changed?)");
    }
  }
  return config.mlsGrid.token ? { token: config.mlsGrid.token, source: "env" } : null;
}

/** The token to use (hot sheet and MRED lookups), or null while MRED isn't connected. */
export const mlsToken = async () => (await active())?.token ?? null;

async function mustToken() {
  const a = await active();
  if (!a) throw serviceUnavailable(NOT_CONNECTED);
  return a.token;
}

const friendly = (e: unknown) => {
  if (e instanceof MlsGridError && (e.status === 401 || e.status === 403)) return "MLS Grid didn't accept that access token. Copy it again from your MLS Grid account (the MRED data feed).";
  if (e instanceof MlsGridError && e.status === 429) return "MLS Grid says too many requests right now. Try again in a few minutes.";
  return `MLS Grid couldn't be reached: ${errText(e)}`;
};

// ---------- admin: Settings › MRED MLS ----------

export async function adminInfo(actor: AuthUser) {
  mustAdmin(actor);
  const [a, s, sync] = await Promise.all([active(), saved(), syncState()]);
  if (a) await ensureSync();
  const [counts] = await db().select({ sales: sql<number>`count(*)::int` }).from(mlsClosedSales);
  const team = await db().select({ id: users.mredAgentId }).from(users).where(and(eq(users.status, "active"), inArray(users.role, ["admin", "ops", "agent"])));
  return {
    connected: !!a,
    source: a?.source ?? "",
    keyHint: a ? `••••${a.token.slice(-4)}` : "",
    savedBy: a?.source === "settings" ? (s.savedBy ?? "") : a ? "server settings" : "",
    savedAt: a?.source === "settings" ? (s.savedAt ?? 0) : 0,
    checkedAt: s.checkedAt ?? 0,
    problem: a ? (s.problem ?? "") : "",
    sync: { sales: counts?.sales ?? 0, caughtUp: !!sync.caughtUp, syncedThrough: sync.cursor ?? "", lastRunAt: sync.lastRunAt ?? 0, lastError: sync.lastError ?? "" },
    agents: { withId: team.filter(t => t.id).length, withoutId: team.filter(t => !t.id).length },
  };
}

export async function connect(actor: AuthUser, rawToken: string) {
  mustAdmin(actor);
  const token = rawToken.trim().replace(/^Bearer\s+/i, "");
  if (!/^\S{16,500}$/.test(token)) throw badRequest("That doesn't look like an MLS Grid access token. Paste the whole token, without spaces.");
  try {
    await checkToken(token);
  } catch (e) {
    throw badRequest(friendly(e));
  }
  await setSetting(SETTING, { sealed: seal(token, PURPOSE), keyHint: `••••${token.slice(-4)}`, savedBy: actor.name || actor.email, savedAt: Date.now(), checkedAt: Date.now() } satisfies Saved, actor.email);
  await ensureSync();
  return adminInfo(actor);
}

/** Test: asks MLS Grid whether the token in use still works. */
export async function test(actor: AuthUser) {
  mustAdmin(actor);
  const a = await active();
  if (!a) throw badRequest(NOT_CONNECTED);
  let problem = "";
  try {
    await checkToken(a.token);
  } catch (e) {
    problem = friendly(e);
  }
  await setSetting(SETTING, { ...(await saved()), checkedAt: Date.now(), problem } satisfies Saved, actor.email);
  return { ok: !problem, problem, info: await adminInfo(actor) };
}

/** Remove: forgets the saved token and turns MRED off (also when the token comes from the server settings). */
export async function disconnect(actor: AuthUser) {
  mustAdmin(actor);
  await setSetting(SETTING, { off: true } satisfies Saved, actor.email);
  return adminInfo(actor);
}

// ---------- the copy of closed sales ----------

/** Queues the sync job unless one is waiting (after a token is saved, and whenever the admin box is opened). */
export async function ensureSync() {
  await enqueueUnique(JOB_MRED_SYNC, { key: "mred" }, "key");
}

async function saveRows(rows: NewMlsClosedSale[], gone: string[]) {
  if (gone.length) await db().delete(mlsClosedSales).where(inArray(mlsClosedSales.listingId, gone));
  if (!rows.length) return;
  await db().insert(mlsClosedSales).values(rows).onConflictDoUpdate({
    target: mlsClosedSales.listingId,
    set: Object.fromEntries(["closeDate", "closePrice", "listAgentId", "coListAgentId", "buyerAgentId", "coBuyerAgentId", "address", "city", "zip", "propertyType", "modifiedAt"]
      .map(k => [k, sql.raw(`excluded.${k.replace(/[A-Z]/g, c => "_" + c.toLowerCase())}`)])),
  });
}

/** One chunk: closed sales changed since the saved point, page by page, saving the point after each page. */
export async function syncChunk(token: string, budgetMs = CHUNK_MS, source: (since: Date, token: string) => AsyncIterable<MlsRecord[]> = closedSales) {
  const state = await syncState();
  const deadline = Date.now() + budgetMs;
  // A second back from the saved point: records changed in the same second as the last page aren't skipped.
  const since = state.cursor ? new Date(Date.parse(state.cursor) - 1000) : new Date("1900-01-01T00:00:00Z");
  let cursor = state.cursor;
  let count = 0;
  let caughtUp = true;
  for await (const page of source(since, token)) {
    const rows: NewMlsClosedSale[] = [];
    const gone: string[] = [];
    for (const r of page) {
      const row = saleRow(r);
      if (row) rows.push(row);
      else if (agentId(r.ListingId)) gone.push(agentId(r.ListingId));
      const t = typeof r.ModificationTimestamp === "string" ? r.ModificationTimestamp : "";
      if (t && !Number.isNaN(Date.parse(t)) && (!cursor || Date.parse(t) > Date.parse(cursor))) cursor = new Date(Date.parse(t)).toISOString();
    }
    await saveRows(rows, gone);
    count += rows.length;
    await setSetting(SYNC_SETTING, { ...state, cursor, caughtUp: false, lastRunAt: Date.now(), lastError: "" } satisfies SyncState, "mred.sync");
    if (Date.now() > deadline) {
      caughtUp = false;
      break;
    }
  }
  await setSetting(SYNC_SETTING, { cursor, caughtUp: caughtUp || !!state.caughtUp, lastRunAt: Date.now(), lastError: "" } satisfies SyncState, "mred.sync");
  return { saved: count, caughtUp, cursor };
}

/** The job: a chunk, then the next run (soon while the history is still loading, else 3am Chicago). Never throws. */
export async function syncJob() {
  const token = await mlsToken();
  if (!token) return; // not connected: stops until a token is saved
  try {
    const r = await syncChunk(token);
    await enqueue(JOB_MRED_SYNC, { key: "mred" }, new Date(r.caughtUp ? nextChicagoHour(Date.now(), 3) : Date.now() + 60_000));
  } catch (e) {
    logger.warn("mred sync failed", { error: errText(e) });
    await setSetting(SYNC_SETTING, { ...(await syncState()), lastRunAt: Date.now(), lastError: friendly(e) } satisfies SyncState, "mred.sync");
    await enqueue(JOB_MRED_SYNC, { key: "mred" }, new Date(Date.now() + 60 * 60_000));
  }
}

// ---------- agents: status, closed sales, listing details ----------

/** Whose MRED ID: the person's own, or (staff who may open other agents' pages) another agent's by email. */
async function agentFor(actor: AuthUser, agentEmail?: string) {
  const own = actor.email.toLowerCase();
  const wanted = agentEmail?.trim().toLowerCase() || own;
  if (wanted !== own && !can(actor, "agents.act_for")) throw forbidden("You can only look up your own sales.");
  const u = await userRepo.findUserByEmail(wanted);
  if (!u || u.status !== "active") throw notFound("That agent isn't on the team.");
  return u;
}

export async function status(actor: AuthUser) {
  mustUse(actor);
  const [a, sync, me] = await Promise.all([active(), syncState(), userRepo.findUserByEmail(actor.email.toLowerCase())]);
  return {
    connected: !!a,
    message: a ? "" : NOT_CONNECTED,
    myAgentId: me?.mredAgentId ?? "",
    salesLoaded: !!sync.caughtUp,
  };
}

export async function sales(actor: AuthUser, q: { period: Period; from?: string; to?: string; side: "list" | "buy" | "both"; agentEmail?: string }) {
  mustUse(actor);
  await mustToken();
  const agent = await agentFor(actor, q.agentEmail);
  const id = agentId(agent.mredAgentId);
  const who = agent.email === actor.email.toLowerCase() ? "Your" : `${agent.name}'s`;
  if (!id) throw badRequest(`${who} MRED agent ID isn't in the Hub yet. An admin adds it in Admin panel › Team roster › Edit profile.`);
  let range: { from: string | null; to: string | null };
  try {
    range = periodRange(q.period, chicagoDay(), q.from, q.to);
  } catch (e) {
    throw badRequest(errText(e));
  }
  const t = mlsClosedSales;
  const list = or(eq(t.listAgentId, id), eq(t.coListAgentId, id))!;
  const buy = or(eq(t.buyerAgentId, id), eq(t.coBuyerAgentId, id))!;
  const sideWhere = q.side === "list" ? list : q.side === "buy" ? buy : or(list, buy)!;
  const where = and(
    sideWhere,
    or(isNull(t.propertyType), not(ilike(t.propertyType, "%lease%"))), // rentals aren't sales
    range.from ? gte(t.closeDate, range.from) : undefined,
    range.to ? lte(t.closeDate, range.to) : undefined,
  );
  const [totals] = await db().select({
    homes: sql<number>`count(*)::int`,
    listSide: sql<number>`(count(*) filter (where ${list}))::int`,
    buySide: sql<number>`(count(*) filter (where ${buy}))::int`,
    volume: sql<number>`coalesce(sum(${t.closePrice}), 0)::float8`,
  }).from(t).where(where);
  const rows = await db().select().from(t).where(where).orderBy(desc(t.closeDate)).limit(100);
  const sync = await syncState();
  return {
    connected: true,
    agent: { name: agent.name, email: agent.email, mredAgentId: id },
    period: q.period, from: range.from, to: range.to, side: q.side,
    homes: totals?.homes ?? 0, // each closed home once
    listSide: totals?.listSide ?? 0,
    buySide: totals?.buySide ?? 0,
    volume: totals?.volume ?? 0,
    salesLoaded: !!sync.caughtUp,
    note: sync.caughtUp ? "" : "The Hub is still loading MRED's past sales, so this number may be low for now.",
    sales: rows.map(r => ({
      mlsNumber: r.listingId, address: r.address ?? "", city: r.city ?? "", closeDate: r.closeDate, closePrice: r.closePrice,
      side: [r.listAgentId === id || r.coListAgentId === id ? "list" : "", r.buyerAgentId === id || r.coBuyerAgentId === id ? "buy" : ""].filter(Boolean).join("+"),
    })),
  };
}

export async function listing(actor: AuthUser, input: string) {
  mustUse(actor);
  const token = await mustToken();
  const n = mlsNumber(input);
  if (!n) throw badRequest("That isn't an MLS number. MRED numbers are digits, like 12345678.");
  let r: MlsRecord | null;
  try {
    r = (await listingById(token, `MRD${n}`)) ?? (await listingById(token, n));
  } catch (e) {
    throw serviceUnavailable(friendly(e));
  }
  if (!r) throw notFound(`MRED has no listing with MLS #${n}.`);
  return { connected: true, listing: listingDetails(r) };
}
