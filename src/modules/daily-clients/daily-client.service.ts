// Past clients of the day, and the Lofty buyers the hot sheet is matched against (was convex/dailyClients.ts).
// Lofty is only read. Nothing here messages a client: agents copy a text and send it themselves.
import { setTimeout as sleep } from "node:timers/promises";
import { config } from "../../config/index.js";
import { lofty, LoftyError, type LoftyMember } from "../../integrations/lofty/lofty.client.js";
import { chicagoDay, chicagoParts } from "../../shared/chicago.js";
import { can } from "../../shared/permissions.js";
import type { AuthUser } from "../../types/auth.js";
import { conflict, forbidden } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import { listUsers } from "../users/user.service.js";
import { buildSnapshot, matchOneMember, type Raw } from "./daily-client.defs.js";
import * as repo from "./daily-client.repository.js";

const BUDGET_MS = 200_000;
const START_HOUR = 6; // Chicago
const NOT_CONNECTED = "Lofty isn't connected to the Hub yet.";

export type Agent = { name: string; email: string; phone?: string | null };
type Get = <T>(path: string) => Promise<T>;

// ---------- Whose page ----------

async function roster(): Promise<Agent[]> {
  return (await listUsers({ status: "active" }))
    .filter(u => u.role === "agent" || u.role === "broker" || u.role === "admin")
    .map(u => ({ name: u.name, email: u.email.toLowerCase(), phone: u.phone }));
}

/** The person's own page, or the agent a staff member picked. `agents` fills the staff picker. */
export async function whose(actor: AuthUser, agentEmail?: string): Promise<{ agent: Agent | null; agents?: { name: string; email: string }[] }> {
  const staff = can(actor, "agents.act_for");
  const own = actor.email.toLowerCase();
  const wanted = agentEmail?.toLowerCase() ?? own;
  if (wanted !== own && !staff) throw forbidden("You can only open your own page.");
  const all = await roster();
  return {
    agent: all.find(a => a.email === wanted) ?? null,
    ...(staff ? { agents: all.map(({ name, email }) => ({ name, email })).sort((a, b) => a.name.localeCompare(b.name)) } : {}),
  };
}

// ---------- Pages ----------

/** An agent's saved buyers and whether they are from today. */
export async function snapshotOf(email: string) {
  const row = await repo.find(email);
  const stale = row?.day !== chicagoDay() || !!row.error;
  return {
    row, day: row?.day ?? null, stale, buyers: row?.data?.buyers ?? [], stats: row?.data?.stats ?? null,
    error: config.lofty.isConfigured ? (row?.error ?? null) : NOT_CONNECTED,
  };
}

export async function mine(actor: AuthUser, agentEmail?: string) {
  const { agent, agents } = await whose(actor, agentEmail);
  if (!agent) return { agentName: null, agentEmail: null, agents, day: null, stale: false, error: null, stats: null, past: [] };
  const s = await snapshotOf(agent.email);
  const done = s.day ? await repo.doneOn(agent.email, s.day) : new Set<string>();
  return {
    agentName: agent.name, agentEmail: agent.email, agents, day: s.day, stale: s.stale, error: s.error, stats: s.stats,
    past: (s.row?.picks ?? []).map(p => ({ ...p, done: done.has(p.leadId) })),
  };
}

export async function markDone(actor: AuthUser, leadId: string, done: boolean, agentEmail?: string) {
  const { agent } = await whose(actor, agentEmail);
  const today = chicagoDay();
  const row = agent ? await repo.find(agent.email) : undefined;
  if (!agent || row?.day !== today || !row.picks?.some(p => p.leadId === leadId)) throw conflict("This list has changed. Reload the page and try again.");
  await repo.setDone(agent.email, leadId, done ? today : null);
  return { ok: true };
}

// ---------- The morning read from Lofty ----------

/** Lofty GET that waits and tries again when Lofty says "too many requests". */
const politeGet: Get = async path => {
  for (let wait = 2_000; ; wait *= 2) {
    try {
      return await lofty(path);
    } catch (e) {
      if (!(e instanceof LoftyError) || e.status !== 429 || wait > 8_000) throw e;
      await sleep(wait);
    }
  }
};

/** Every page or an error: a half-read list would quietly hide clients. */
export async function readTransactions(get: Get): Promise<Raw[]> {
  const out: Raw[] = [];
  for (let page = 0; page < 100; page++) {
    const b = await get<{ pageData?: Raw[]; totalCount?: number }>(`/v2.0/transactions?pageSize=100&pageNum=${page}&transactionType=All`);
    if (!Array.isArray(b?.pageData) || !Number.isFinite(b.totalCount)) break;
    out.push(...b.pageData);
    if (out.length >= b.totalCount!) return out;
    if (!b.pageData.length) break;
  }
  throw new Error("Lofty's transactions didn't load completely");
}

export async function readLeads(get: Get, userId: number): Promise<Raw[]> {
  const out = new Map<string, Raw>();
  let scroll = "";
  for (let page = 0; page < 400; page++) {
    const b = await get<{ leads?: Raw[]; _metadata?: { total?: number; scrollId?: string } }>(
      `/v1.0/leads?assignedUserId=${userId}&limit=100${scroll ? `&scrollId=${encodeURIComponent(scroll)}` : ""}`);
    const total = b?._metadata?.total;
    if (!Array.isArray(b?.leads) || typeof total !== "number") break;
    const before = out.size;
    for (const l of b.leads) out.set(String(l.leadId), l);
    if (out.size >= total) return [...out.values()];
    scroll = b._metadata?.scrollId ?? "";
    if (out.size === before || !scroll) break; // the same page again, or no way on
  }
  throw new Error("Lofty's leads didn't load completely");
}

/** Cron: agents without today's list, longest-waiting first, inside a time budget. The next run does the rest and retries failures. */
export async function refreshAll(get: Get = politeGet, now = Date.now()) {
  if (!config.lofty.isConfigured) return { skipped: "LOFTY_API_KEY is not set" };
  if (chicagoParts(now).hh < START_HOUR) return { skipped: "before 6am in Chicago" };
  const started = Date.now();
  const day = chicagoDay(now);
  const states = new Map((await repo.listStates()).map(s => [s.agentEmail, s]));
  const waiting = (await roster())
    .filter(a => states.get(a.email)?.day !== day)
    .sort((a, b) => (states.get(a.email)?.attemptedAt?.getTime() ?? 0) - (states.get(b.email)?.attemptedAt?.getTime() ?? 0));
  const out = { day, saved: 0, failed: 0, notInLofty: 0, leftForNextRun: 0 };
  if (!waiting.length) return out;

  let members: LoftyMember[];
  let transactions: Raw[];
  try {
    const m = await get<{ members?: LoftyMember[] }>("/v1.0/members?limit=100");
    if (!Array.isArray(m?.members)) throw new Error("Lofty's members didn't load");
    members = m.members;
    transactions = await readTransactions(get);
  } catch (e) {
    logger.warn("daily clients: Lofty failed", { error: String(e).slice(0, 300) });
    for (const a of waiting) await repo.saveError(a, "Lofty didn't answer this morning. We keep trying until noon.");
    return { ...out, failed: waiting.length };
  }
  for (const a of waiting) {
    if (Date.now() - started > BUDGET_MS) {
      out.leftForNextRun++;
      continue;
    }
    const member = matchOneMember(members, a);
    if (!member) {
      out.notInLofty++;
      await repo.saveError(a, "We couldn't find one Lofty account with your email, name or phone. Ask the office to check it.");
      continue;
    }
    try {
      const id = member.memberUserId ?? member.id;
      await repo.saveDay(a, id, day, buildSnapshot(await readLeads(get, id), transactions, id, day));
      out.saved++;
    } catch (e) {
      out.failed++;
      logger.warn("daily clients: agent failed", { agent: a.email, error: String(e).slice(0, 300) });
      await repo.saveError(a, "Lofty didn't finish this morning's update. We keep trying until noon.");
    }
  }
  return out;
}
