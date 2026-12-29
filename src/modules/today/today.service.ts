// Home "Today" per agent (was convex/hubToday.ts). Read-only against Lofty.
// - mine(): the stored day for the signed-in agent (staff can view any agent on the roster).
// - requestRefresh(): rebuilds one agent's day now, at most once per 10 minutes.
// - refreshAll(): the 3x/day cron (~6am, 11am, 4pm Chicago), stalest agents first, inside a time budget.
import { eq } from "drizzle-orm";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { lofty, LoftyError, matchMember, members, type LoftyMember } from "../../integrations/lofty/lofty.client.js";
import type { AuthUser } from "../../types/auth.js";
import { forbidden } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import { listAssignableAgents } from "../users/user.service.js";
import { buildToday, type TodayData } from "./today.lofty.js";
import { loftyToday, type LoftyTodayRow } from "./today.model.js";
import { can } from "../../shared/permissions.js";

const REFRESH_COOLDOWN_MS = 10 * 60_000;
const REFRESHING_SHOWN_MS = 5 * 60_000; // a refresh older than this is treated as dead
const CRON_BUDGET_MS = 240_000;

type Agent = { name: string; email: string };
const isStaff = (u: AuthUser) => can(u, "agents.act_for");

/** Agents with a Lofty day: active agents and admins (ops and guests aren't agents). */
async function rosterAgents(): Promise<Agent[]> {
  return (await listAssignableAgents()).filter(a => a.role !== "ops").map(a => ({ name: a.name, email: a.email.toLowerCase() }));
}

/** Whose day to show: staff may pick an agent by name; everyone else sees their own. */
async function targetAgent(actor: AuthUser, agentName?: string): Promise<Agent | null> {
  const roster = await rosterAgents();
  if (agentName && isStaff(actor)) return roster.find(a => a.name === agentName) ?? null;
  return roster.find(a => a.email === actor.email.toLowerCase()) ?? null;
}

/** Staff who aren't an agent in Lofty (most admins/ops) see the whole team's day by default.
 *  Staff who are in Lofty (their own day has been built at least once) see their own. */
async function teamByDefault(actor: AuthUser, agentName?: string): Promise<boolean> {
  if (!isStaff(actor) || agentName) return false;
  const own = await findRow(actor.email.toLowerCase());
  return !own?.loftyUserId;
}

type Tagged<T> = T & { agent: string };
export type TeamTodayData = {
  newLeads: Tagged<TodayData["newLeads"][number]>[];
  followUps: Tagged<TodayData["followUps"][number]>[];
  appointments: Tagged<TodayData["appointments"][number]>[];
  quiet: Tagged<TodayData["quiet"][number]>[];
  quietCount: number;
  olderOverdue: number;
  activeLeads: number;
};

/** Every agent's stored day in one list, each row tagged with its agent. Calls first by time. */
async function teamView(): Promise<TodayView> {
  const rows = (await getOrm().select().from(loftyToday)).filter(r => r.data && r.loftyUserId);
  const tag = <T>(list: T[], agent: string) => list.map(x => ({ ...x, agent }));
  const data: TeamTodayData = { newLeads: [], followUps: [], appointments: [], quiet: [], quietCount: 0, olderOverdue: 0, activeLeads: 0 };
  for (const r of rows) {
    const d = r.data!;
    data.newLeads.push(...tag(d.newLeads, r.agentName));
    data.followUps.push(...tag(d.followUps, r.agentName));
    data.appointments.push(...tag(d.appointments, r.agentName));
    data.quiet.push(...tag(d.quiet, r.agentName));
    data.quietCount += d.quietCount;
    data.olderOverdue += d.olderOverdue;
    data.activeLeads += d.activeLeads;
  }
  data.appointments.sort((a, b) => a.at - b.at);
  data.newLeads.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  data.followUps.sort((a, b) => Number(b.overdue) - Number(a.overdue) || a.at - b.at);
  data.quiet.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  const now = Date.now();
  const updated = rows.map(r => r.updatedAt?.getTime() ?? 0);
  return {
    agentName: null,
    team: true,
    teamAgents: rows.length,
    data: rows.length ? data : null,
    // The oldest agent's day: "Lofty 3 h ago" means every agent is at least that fresh.
    updatedAt: updated.length ? Math.min(...updated) : 0,
    refreshing: (await getOrm().select().from(loftyToday)).some(r => r.refreshing && now - (r.requestedAt?.getTime() ?? 0) < REFRESHING_SHOWN_MS),
    error: config.lofty.isConfigured ? null : "Lofty isn't connected to this Hub yet.",
  };
}

/** Names for staff's "View as" picker: active agents on the roster. */
async function pickList(actor: AuthUser): Promise<string[] | undefined> {
  if (!isStaff(actor)) return undefined;
  return (await listAssignableAgents()).filter(a => a.role === "agent" || a.role === "broker" || a.role === "admin").map(a => a.name).sort((a, b) => a.localeCompare(b));
}

const findRow = async (email: string) => (await getOrm().select().from(loftyToday).where(eq(loftyToday.agentEmail, email)).limit(1))[0];

async function upsert(agent: Agent, patch: Partial<Omit<LoftyTodayRow, "agentEmail" | "agentName">>) {
  await getOrm()
    .insert(loftyToday)
    .values({ agentEmail: agent.email, agentName: agent.name, ...patch })
    .onConflictDoUpdate({ target: loftyToday.agentEmail, set: { agentName: agent.name, ...patch } });
}

export type TodayView = {
  agentName: string | null;
  data: TodayData | TeamTodayData | null;
  updatedAt: number;
  refreshing: boolean;
  error: string | null;
  /** Staff not in Lofty: the whole team's day (rows carry `agent`). */
  team?: boolean;
  teamAgents?: number;
  /** Staff only: who "View as" can pick. */
  agents?: string[];
};

export async function mine(actor: AuthUser, agentName?: string): Promise<TodayView> {
  const agents = await pickList(actor);
  if (await teamByDefault(actor, agentName)) return { ...(await teamView()), agents };
  const agent = await targetAgent(actor, agentName);
  if (!agent) return { agentName: null, data: null, updatedAt: 0, refreshing: false, error: null, agents };
  const row = await findRow(agent.email);
  return {
    agents,
    agentName: agent.name,
    data: row?.data ?? null,
    updatedAt: row?.updatedAt?.getTime() ?? 0,
    refreshing: !!row?.refreshing && Date.now() - (row.requestedAt?.getTime() ?? 0) < REFRESHING_SHOWN_MS,
    error: row?.error ?? (config.lofty.isConfigured ? null : "Lofty isn't connected to this Hub yet."),
  };
}

/** Rebuilds one agent's day and stores it (or a readable error, keeping the last good day). */
export async function refreshAgent(agent: Agent, known?: { loftyUserId?: number | null; members?: LoftyMember[] }): Promise<"ok" | "not-found" | "error" | "off"> {
  if (!config.lofty.isConfigured) {
    await upsert(agent, { refreshing: false, error: "Lofty isn't connected to this Hub yet." });
    return "off";
  }
  try {
    const id = known?.loftyUserId ?? matchMember(known?.members ?? (await members()), agent.email, agent.name);
    if (!id) {
      await upsert(agent, { refreshing: false, error: "Not found in Lofty — ask Atom to add you." });
      return "not-found";
    }
    const data = await buildToday(path => lofty(path), id);
    await upsert(agent, { loftyUserId: id, data, updatedAt: new Date(), refreshing: false, error: null });
    return "ok";
  } catch (e) {
    const auth = e instanceof LoftyError && e.isAuth;
    logger.warn("today: Lofty refresh failed", { agent: agent.email, error: String(e).slice(0, 300) });
    await upsert(agent, { refreshing: false, error: auth ? "Lofty refused the API key. Showing the last update." : "Lofty didn't answer. Showing the last update." });
    return "error";
  }
}

/** The refresh button / auto-refresh on open. Runs right away; skipped inside the 10-minute cooldown. */
export async function requestRefresh(actor: AuthUser, agentName?: string): Promise<{ started: boolean; more?: boolean }> {
  if (await teamByDefault(actor, agentName)) return refreshTeam();
  const agent = await targetAgent(actor, agentName);
  if (!agent) throw forbidden("Sign in with your own @spacematchinc.com email to see your Lofty day.");
  const row = await findRow(agent.email);
  const now = Date.now();
  if (row && (now - (row.requestedAt?.getTime() ?? 0) < REFRESH_COOLDOWN_MS || now - (row.updatedAt?.getTime() ?? 0) < REFRESH_COOLDOWN_MS)) {
    return { started: false };
  }
  await upsert(agent, { refreshing: true, requestedAt: new Date(now) });
  await refreshAgent(agent, { loftyUserId: row?.loftyUserId });
  return { started: true };
}

const TEAM_BUDGET_MS = 14_000; // inside the API's 20 s request limit

/** Team view's refresh button: the stalest agents (not refreshed in 10 min) until the time budget.
 *  "more" = some agents are still waiting; the next tap (or the cron) does them. */
async function refreshTeam(): Promise<{ started: boolean; more?: boolean }> {
  if (!config.lofty.isConfigured) return { started: false };
  const result = await refreshAll(TEAM_BUDGET_MS, REFRESH_COOLDOWN_MS);
  const done = Object.entries(result).filter(([k]) => k !== "agents" && k !== "leftForNextRun" && k !== "fresh").reduce((n, [, v]) => n + (v as number), 0);
  return { started: done > 0, more: !!(result as Record<string, number>).leftForNextRun };
}

/** Cron "lofty-today": every agent, stalest first; stops at the time budget (the next run continues).
 *  skipFresherThanMs: leave agents refreshed that recently alone (the team refresh button). */
export async function refreshAll(budgetMs = CRON_BUDGET_MS, skipFresherThanMs = 0) {
  if (!config.lofty.isConfigured) return { skipped: "LOFTY_API_KEY is not set" };
  const started = Date.now();
  const list = await members();
  const rows = new Map((await getOrm().select().from(loftyToday)).map(r => [r.agentEmail, r]));
  const agents = (await rosterAgents()).sort((a, b) => (rows.get(a.email)?.updatedAt?.getTime() ?? 0) - (rows.get(b.email)?.updatedAt?.getTime() ?? 0));
  const out: Record<string, number> = { agents: agents.length };
  for (const a of agents) {
    const updated = rows.get(a.email)?.updatedAt?.getTime() ?? 0;
    if (skipFresherThanMs && Date.now() - updated < skipFresherThanMs) {
      out.fresh = (out.fresh ?? 0) + 1;
      continue;
    }
    if (Date.now() - started > budgetMs) {
      out.leftForNextRun = (out.leftForNextRun ?? 0) + 1;
      continue;
    }
    // Match fresh each run so a corrected Lofty email/name is picked up.
    const r = await refreshAgent(a, { loftyUserId: matchMember(list, a.email, a.name) ?? null, members: list });
    out[r] = (out[r] ?? 0) + 1;
  }
  return out;
}
