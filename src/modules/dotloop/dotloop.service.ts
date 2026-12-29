// dotloop for agents (read-only). The agent turns dotloop on in Settings → App connections, approves the
// Hub on dotloop's page, and comes back connected. A sync then copies their loops (transactions) into
// dotloop_loops: summary for every loop, plus details (address, dates, price) and incomplete tasks for
// active ones. Home "Needs you now" and listings read that copy, never dotloop directly.
//
// Rate limit (100 requests/min per agent): the sync is incremental. A loop's details and tasks are read
// again only when dotloop's `updated` time changed, and each run stops at a time budget; the next run
// (Refresh button, or the cron every few hours) carries on where it stopped.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { and, asc, eq, notInArray } from "drizzle-orm";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import {
  authorizeUrl,
  type DotloopAccount,
  type DotloopDetail,
  DotloopError,
  type DotloopLoop,
  type DotloopProfile,
  type DotloopTask,
  type DotloopTokens,
  dotloopGet,
  exchangeCode,
  refreshTokens,
  revoke,
} from "../../integrations/dotloop/dotloop.client.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, serviceUnavailable } from "../../utils/http-error.js";
import { newId } from "../../utils/id.js";
import { logger } from "../../utils/logger.js";
import { open, seal } from "../../utils/secret-box.js";
import { enqueue } from "../jobs/job.service.js";
import { type DotloopConnection, type DotloopOpenTask, dotloopConnections, dotloopLoops } from "./dotloop.model.js";
import { can } from "../../shared/permissions.js";

export const JOB_DOTLOOP_SYNC = "dotloop.sync";
const ACCESS = "dotloop-access-token";
const REFRESH = "dotloop-refresh-token";
const STATE_TTL_MS = 10 * 60_000;
const SYNC_COOLDOWN_MS = 2 * 60_000;
const MAX_PAGES = 5; // 500 most recently updated loops
const RECENT_CLOSED_DAYS = 45; // closed loops kept this long (a listing shows "Sold")
const DAY = 86_400_000;
const CLOSED = /SOLD|LEASED|ARCHIVED|WITHDRAWN|EXPIRED|CANCEL|TERMINATED/i;

const db = () => getOrm();
const emailOf = (u: AuthUser) => u.email.toLowerCase();
const isStaff = (u: AuthUser) => can(u, "agents.act_for");

function requireConfigured() {
  if (!config.dotloop.isConfigured || !config.auth.secret) {
    throw serviceUnavailable("dotloop isn't set up on this Hub yet. Ask Michael or the developers.");
  }
}

async function connectionOf(email: string) {
  const [row] = await db().select().from(dotloopConnections).where(eq(dotloopConnections.email, email.toLowerCase())).limit(1);
  return row ?? null;
}

/** What Settings shows. Never the tokens. */
function view(c: DotloopConnection) {
  return {
    enabled: c.enabled,
    accountLabel: c.accountLabel,
    profileName: c.profileName,
    connectedAt: c.connectedAt,
    loopCount: c.loopCount,
    lastSyncAt: c.lastSyncAt,
    syncing: !!c.syncRequestedAt && (!c.lastSyncAt || c.syncRequestedAt > c.lastSyncAt) && Date.now() - c.syncRequestedAt.getTime() < 5 * 60_000,
    lastError: c.lastError,
    lastErrorAt: c.lastErrorAt,
    needsReconnect: c.needsReconnect,
  };
}

export async function mine(actor: AuthUser) {
  const c = await connectionOf(emailOf(actor));
  return { configured: config.dotloop.isConfigured, connection: c ? view(c) : null };
}

// ---- Connect (OAuth) -------------------------------------------------------------------------------

/** `state` = signed {user, expiry, nonce}: the callback must come back to the same signed-in agent. */
function signState(userId: string) {
  const payload = Buffer.from(JSON.stringify({ u: userId, e: Date.now() + STATE_TTL_MS, n: randomBytes(12).toString("base64url") })).toString("base64url");
  const mac = createHmac("sha256", config.auth.secret!).update(`dotloop:v1:${payload}`).digest("base64url");
  return `${payload}.${mac}`;
}

function checkState(state: unknown, userId: string) {
  if (typeof state !== "string") return false;
  const [payload, mac] = state.split(".");
  if (!payload || !mac) return false;
  const expected = Buffer.from(createHmac("sha256", config.auth.secret!).update(`dotloop:v1:${payload}`).digest("base64url"));
  const actual = Buffer.from(mac);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return false;
  try {
    const v = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { u?: string; e?: number };
    return v.u === userId && typeof v.e === "number" && v.e > Date.now();
  } catch {
    return false;
  }
}

/** The dotloop approval page for this agent (the browser goes there). */
export function connectUrl(actor: AuthUser) {
  requireConfigured();
  if (actor.role === "guest") throw badRequest("Guests can't connect dotloop.");
  return { url: authorizeUrl(signState(actor.id)) };
}

/** dotloop sends the agent back here. Returns where to send the browser next (Settings, with a result). */
export async function handleCallback(actor: AuthUser, query: Record<string, unknown>): Promise<string> {
  const back = (result: string) => `${config.appUrl}/settings?app=dotloop&dotloop=${result}`;
  if (!config.dotloop.isConfigured || !config.auth.secret) return back("not-configured");
  if (!checkState(query.state, actor.id)) return back("expired");
  if (query.error || typeof query.code !== "string") return back("cancelled");

  try {
    const tokens = await exchangeCode(query.code, String(query.state));
    const account = (await dotloopGet<{ data: DotloopAccount }>(tokens.accessToken, "/account")).data;
    const profiles = (await dotloopGet<{ data: DotloopProfile[] }>(tokens.accessToken, "/profile")).data ?? [];
    // Loops are only readable on INDIVIDUAL profiles: the agent's default one if it is individual.
    const individual = profiles.filter(p => p.type === "INDIVIDUAL");
    const profile = individual.find(p => p.id === account.defaultProfileId) ?? individual.find(p => p.default) ?? individual[0] ?? null;
    const name = [account.firstName, account.lastName].filter(Boolean).join(" ");
    const accountLabel = [name, account.email].filter(Boolean).join(" · ").slice(0, 160) || "dotloop";
    const values = {
      userId: actor.id,
      email: emailOf(actor),
      ...sealTokens(tokens),
      accountId: account.id,
      accountLabel,
      profileId: profile?.id ?? null,
      profileName: profile?.name ?? null,
      enabled: true,
      needsReconnect: false,
      lastError: profile ? null : "No individual dotloop profile found, so there are no loops to read.",
      lastErrorAt: profile ? null : new Date(),
      connectedAt: new Date(),
    };
    await db()
      .insert(dotloopConnections)
      .values({ id: newId(), ...values })
      .onConflictDoUpdate({ target: dotloopConnections.email, set: values });
    if (profile) await queueSync(emailOf(actor));
    return back("connected");
  } catch (e) {
    logger.warn("dotloop: connect failed", { user: actor.email, error: String(e).slice(0, 300) });
    return back("failed");
  }
}

function sealTokens(t: DotloopTokens) {
  return { accessToken: seal(t.accessToken, ACCESS), refreshToken: seal(t.refreshToken, REFRESH), expiresAt: t.expiresAt, scope: t.scope };
}

export async function setEnabled(actor: AuthUser, enabled: boolean) {
  const c = await connectionOf(emailOf(actor));
  if (!c) throw badRequest("Connect dotloop first.");
  await db().update(dotloopConnections).set({ enabled }).where(eq(dotloopConnections.id, c.id));
  if (enabled) await queueSync(c.email);
  return mine(actor);
}

/** Revokes the Hub's access at dotloop and forgets the tokens and the copied loops. */
export async function disconnect(actor: AuthUser) {
  const c = await connectionOf(emailOf(actor));
  if (c) {
    try {
      await revoke(open(c.accessToken, ACCESS));
    } catch {
      // Unreadable token (secret rotated): nothing to revoke.
    }
    await db().delete(dotloopLoops).where(eq(dotloopLoops.agentEmail, c.email));
    await db().delete(dotloopConnections).where(eq(dotloopConnections.id, c.id));
  }
  return { connection: null, configured: config.dotloop.isConfigured };
}

// ---- Tokens ---------------------------------------------------------------------------------------

const refreshing = new Map<string, Promise<string>>();

/** A valid access token, refreshed 5 minutes before it expires. dotloop keeps one valid token per agent,
 *  so refreshes for the same agent share one call (in this process). */
async function accessToken(c: DotloopConnection): Promise<string> {
  if (c.expiresAt.getTime() - Date.now() > 5 * 60_000) return open(c.accessToken, ACCESS);
  const running = refreshing.get(c.id);
  if (running) return running;
  const job = (async () => {
    try {
      const fresh = await refreshTokens(open(c.refreshToken, REFRESH));
      await db().update(dotloopConnections).set(sealTokens(fresh)).where(eq(dotloopConnections.id, c.id));
      return fresh.accessToken;
    } catch (e) {
      if (e instanceof DotloopError && e.isAuth) await markReconnect(c, "dotloop ended the Hub's access. Turn dotloop on again to reconnect.");
      throw e;
    } finally {
      refreshing.delete(c.id);
    }
  })();
  refreshing.set(c.id, job);
  return job;
}

async function markReconnect(c: DotloopConnection, error: string) {
  await db().update(dotloopConnections).set({ needsReconnect: true, lastError: error, lastErrorAt: new Date() }).where(eq(dotloopConnections.id, c.id));
}

// ---- Sync -----------------------------------------------------------------------------------------

export async function queueSync(email: string) {
  await db().update(dotloopConnections).set({ syncRequestedAt: new Date() }).where(eq(dotloopConnections.email, email));
  await enqueue(JOB_DOTLOOP_SYNC, { email });
}

/** Settings "Sync now": runs right away (inside a time budget), at most every 2 minutes. */
export async function syncNow(actor: AuthUser) {
  const c = await connectionOf(emailOf(actor));
  if (!c) throw badRequest("Connect dotloop first.");
  if (c.needsReconnect) throw badRequest("dotloop needs you to connect again: turn the switch off and on.");
  if (c.lastSyncAt && Date.now() - c.lastSyncAt.getTime() < SYNC_COOLDOWN_MS) return { ran: false, ...(await mine(actor)) };
  await db().update(dotloopConnections).set({ syncRequestedAt: new Date() }).where(eq(dotloopConnections.id, c.id));
  const result = await syncConnection(c, 25_000);
  return { ran: true, more: result.more, ...(await mine(actor)) };
}

/** "01/31/2017" → that day at noon UTC (no timezone drift when shown in Chicago). */
function usDate(s?: string): Date | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec((s ?? "").trim());
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[3]), Number(m[1]) - 1, Number(m[2]), 12));
  return Number.isNaN(d.getTime()) ? null : d;
}

const isoTime = (s?: string) => {
  const t = s ? Date.parse(s) : Number.NaN;
  return Number.isFinite(t) ? new Date(t) : null;
};

function addressOf(detail: DotloopDetail) {
  const a = detail["Property Address"] ?? {};
  const street = [a["Street Number"], a["Street Name"], a["Unit Number"] ? `Unit ${a["Unit Number"]}` : ""].filter(Boolean).join(" ").trim();
  return { street: street || null, city: a.City || null, state: a["State/Prov"] || null, zip: a["Zip/Postal Code"] || null, mlsNumber: a["MLS Number"] || null };
}

async function openTasks(token: string, base: string, now: number): Promise<DotloopOpenTask[]> {
  const lists = (await dotloopGet<{ data?: { id: number }[] }>(token, `${base}/tasklist`)).data ?? [];
  const out: DotloopOpenTask[] = [];
  for (const list of lists) {
    const tasks = (await dotloopGet<{ data?: DotloopTask[] }>(token, `${base}/tasklist/${list.id}/task`)).data ?? [];
    for (const t of tasks) {
      if (t.completed) continue;
      const due = isoTime(t.due)?.getTime() ?? null;
      if (due === null) continue; // only tasks with a date can be "due"
      out.push({ name: t.name.slice(0, 200), due, overdue: due < now });
    }
  }
  return out.sort((a, b) => (a.due ?? 0) - (b.due ?? 0)).slice(0, 20);
}

/** One agent: loop list (newest first), then details + tasks for active loops that changed. */
export async function syncConnection(c: DotloopConnection, budgetMs: number): Promise<{ more: boolean }> {
  const started = Date.now();
  if (!c.enabled || c.needsReconnect || !c.profileId) return { more: false };
  try {
    const token = await accessToken(c);
    const profileBase = `/profile/${c.profileId}/loop`;
    const loops: DotloopLoop[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const body = await dotloopGet<{ data?: DotloopLoop[]; meta?: { total?: number } }>(token, `${profileBase}?batch_size=100&batch_number=${page}&sort=updated:desc`);
      const batch = body.data ?? [];
      loops.push(...batch);
      if (batch.length < 100) break;
    }
    const now = Date.now();
    const keep = loops.filter(l => !CLOSED.test(l.status ?? "") || (isoTime(l.updated)?.getTime() ?? 0) > now - RECENT_CLOSED_DAYS * DAY);
    const stored = new Map(
      (await db().select({ loopId: dotloopLoops.loopId, updated: dotloopLoops.dotloopUpdatedAt }).from(dotloopLoops).where(eq(dotloopLoops.agentEmail, c.email))).map(r => [r.loopId, r.updated?.getTime() ?? null]),
    );

    // Summaries first (cheap, already fetched), so the list is right even if details stop at the budget.
    for (const l of keep) {
      const summary = {
        agentEmail: c.email,
        loopId: l.id,
        profileId: c.profileId,
        name: l.name.slice(0, 300),
        status: l.status ?? null,
        transactionType: l.transactionType ?? null,
        loopUrl: (l.loopUrl ?? "").replace("dootloop.com", "dotloop.com") || null,
        totalTasks: l.totalTaskCount ?? 0,
        completedTasks: l.completedTaskCount ?? 0,
        syncedAt: new Date(),
      };
      await db().insert(dotloopLoops).values({ id: `${c.email}:${l.id}`, ...summary }).onConflictDoUpdate({ target: dotloopLoops.id, set: summary });
    }
    // Loops gone from dotloop (or closed long ago) leave the Hub's copy.
    const ids = keep.map(l => l.id);
    await db().delete(dotloopLoops).where(and(eq(dotloopLoops.agentEmail, c.email), ids.length ? notInArray(dotloopLoops.loopId, ids) : undefined));

    // Details + open tasks for loops that changed since the last read, active ones first.
    const changed = keep
      .filter(l => (isoTime(l.updated)?.getTime() ?? 0) !== stored.get(l.id))
      .sort((a, b) => Number(CLOSED.test(a.status ?? "")) - Number(CLOSED.test(b.status ?? "")));
    let more = false;
    for (const l of changed) {
      if (Date.now() - started > budgetMs) {
        more = true;
        break;
      }
      const base = `${profileBase}/${l.id}`;
      const detail = (await dotloopGet<{ data?: DotloopDetail }>(token, `${base}/detail`)).data ?? {};
      const tasks = CLOSED.test(l.status ?? "") ? [] : await openTasks(token, base, now);
      const listing = detail["Listing Information"] ?? {};
      const fin = detail.Financials ?? {};
      await db()
        .update(dotloopLoops)
        .set({
          ...addressOf(detail),
          price: fin["Purchase/Sale Price"] || listing["Current Price"] || null,
          closingDate: usDate(detail["Contract Dates"]?.["Closing Date"]),
          listingDate: usDate(listing["Listing Date"]),
          expirationDate: usDate(listing["Expiration Date"]),
          openTasks: tasks,
          dotloopUpdatedAt: isoTime(l.updated),
        })
        .where(eq(dotloopLoops.id, `${c.email}:${l.id}`));
    }

    await db()
      .update(dotloopConnections)
      .set({ loopCount: keep.length, lastSyncAt: new Date(), lastError: null, lastErrorAt: null })
      .where(eq(dotloopConnections.id, c.id));
    if (more) await enqueue(JOB_DOTLOOP_SYNC, { email: c.email }); // carry on in the background
    return { more };
  } catch (e) {
    const auth = e instanceof DotloopError && e.isAuth;
    logger.warn("dotloop: sync failed", { agent: c.email, error: String(e).slice(0, 300) });
    if (auth) await markReconnect(c, "dotloop refused the Hub's access. Turn dotloop off and on again to reconnect.");
    else await db().update(dotloopConnections).set({ lastError: "Couldn't read dotloop. Trying again later.", lastErrorAt: new Date() }).where(eq(dotloopConnections.id, c.id));
    if (auth) return { more: false };
    throw e; // the job runner retries
  }
}

/** Job handler: one agent. */
export async function syncByEmail(email: string) {
  const c = await connectionOf(email);
  if (c) await syncConnection(c, 50_000);
}

/** Cron "dotloop-sync": every connected agent, stalest first, inside a time budget. */
export async function syncAll(budgetMs = 240_000) {
  if (!config.dotloop.isConfigured) return { skipped: "DOTLOOP_CLIENT_ID is not set" };
  const started = Date.now();
  const list = await db()
    .select()
    .from(dotloopConnections)
    .where(and(eq(dotloopConnections.enabled, true), eq(dotloopConnections.needsReconnect, false)))
    .orderBy(asc(dotloopConnections.lastSyncAt));
  const out = { agents: list.length, synced: 0, failed: 0, leftForNextRun: 0 };
  for (const c of list) {
    const left = budgetMs - (Date.now() - started);
    if (left < 20_000) {
      out.leftForNextRun++;
      continue;
    }
    try {
      await syncConnection(c, Math.min(left - 15_000, 60_000));
      out.synced++;
    } catch {
      out.failed++;
    }
  }
  return out;
}

// ---- Reading the copy -----------------------------------------------------------------------------

export type LoopView = {
  id: number;
  agentEmail: string;
  name: string;
  status: string | null;
  transactionType: string | null;
  loopUrl: string | null;
  address: string | null;
  closingDate: Date | null;
  expirationDate: Date | null;
  openTasks: DotloopOpenTask[];
  totalTasks: number;
  completedTasks: number;
};

/** The agent's loops (staff: ?agent=email, or everyone with all=true). Active first, then by closing date. */
export async function loops(actor: AuthUser, opts: { agent?: string; all?: boolean }) {
  const who = isStaff(actor) && opts.all ? null : isStaff(actor) && opts.agent ? opts.agent.toLowerCase() : emailOf(actor);
  const rows = await db()
    .select()
    .from(dotloopLoops)
    .where(who ? eq(dotloopLoops.agentEmail, who) : undefined);
  const items: LoopView[] = rows
    .map(r => ({
      id: r.loopId,
      agentEmail: r.agentEmail,
      name: r.name,
      status: r.status,
      transactionType: r.transactionType,
      loopUrl: r.loopUrl,
      address: [r.street, r.city, r.state, r.zip].filter(Boolean).join(", ") || null,
      closingDate: r.closingDate,
      expirationDate: r.expirationDate,
      openTasks: r.openTasks,
      totalTasks: r.totalTasks,
      completedTasks: r.completedTasks,
    }))
    .sort((a, b) => Number(CLOSED.test(a.status ?? "")) - Number(CLOSED.test(b.status ?? "")) || (a.closingDate?.getTime() ?? Infinity) - (b.closingDate?.getTime() ?? Infinity));
  return { items };
}

/** Staff overview (admin panel): who is connected and how their sync is doing. */
export async function connectionsOverview(actor: AuthUser) {
  if (!isStaff(actor)) throw badRequest("Staff only.");
  const rows = await db().select().from(dotloopConnections).orderBy(asc(dotloopConnections.email));
  return { configured: config.dotloop.isConfigured, items: rows.map(c => ({ email: c.email, ...view(c) })) };
}
