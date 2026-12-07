// Builds an agent's "Today" from Lofty, READ-ONLY (ported from convex/hubToday.ts buildToday).
// New leads assigned, follow-ups due, appointments/showings, hot leads gone quiet. Code only, no AI.
// Lofty's team key only exposes tasks per lead, so we read tasks for the agent's active pipeline
// plus newly assigned leads. `get` is the Lofty GET call, passed in so tests can use a fake Lofty.

export type TodayLead = { leadId: string; name: string; phone?: string; email?: string; source?: string; stage?: string; at?: number };
export type TodayTask = { id: string; leadId: string; name: string; phone?: string; what: string; type: string; at: number; overdue: boolean };
export type TodayData = {
  newLeads: TodayLead[];
  followUps: TodayTask[];
  appointments: TodayTask[];
  quiet: TodayLead[];
  quietCount: number;
  olderOverdue: number;
  activeLeads: number;
};

type Get = <T>(path: string) => Promise<T>;
type Lead = {
  leadId: number | string;
  firstName?: string;
  lastName?: string;
  emails?: string[];
  phones?: string[];
  source?: string;
  stage?: string;
  assignTime?: string;
  createTime?: string;
  lastTouch?: string;
};
type Task = { id: number | string; finishFlag?: boolean; assignedUserId?: number; startAt?: string; endAt?: string; type?: string; content?: string };

const HOT_STAGES = ["Connected Qualifying", "Appointment Set", "Active Client", "Under Contract"];
const QUIET_STAGES = new Set(["Connected Qualifying", "Appointment Set", "Active Client"]);
const NEW_LEAD_HOURS = 72;
const QUIET_DAYS = 14;
const OVERDUE_WINDOW_DAYS = 30;
const MAX_LEADS = 320;
const HOUR = 3_600_000;
const DAY = 86_400_000;

/** Lofty v1 times look like "2026-10-02T17:19:56GMT"; v2 are ISO with an offset. */
export const loftyTime = (s?: string | null): number | undefined => {
  if (!s) return undefined;
  const ms = Date.parse(s.replace(/GMT$/, "Z").replace(/C[DS]T$/, ""));
  return Number.isFinite(ms) ? ms : undefined;
};

/** Last millisecond of today in Chicago. */
export function chicagoDayEnd(now: number): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "numeric", second: "numeric", hour12: false }).formatToParts(new Date(now));
  const g = (k: string) => Number(parts.find(p => p.type === k)?.value ?? 0) % 24;
  const msSinceMidnight = ((g("hour") * 60 + g("minute")) * 60 + g("second")) * 1000;
  return now - msSinceMidnight + DAY - 1;
}

const leadName = (l: Lead) => `${l.firstName ?? ""} ${l.lastName ?? ""}`.trim() || (l.emails?.[0] ?? "Lead");
const toLead = (l: Lead): TodayLead => ({
  leadId: String(l.leadId),
  name: leadName(l),
  phone: l.phones?.[0] || undefined,
  email: l.emails?.[0] || undefined,
  source: l.source || undefined,
  stage: l.stage || undefined,
  at: loftyTime(l.assignTime) ?? loftyTime(l.createTime),
});

/** Runs fn over items, at most n at a time. */
async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]!);
    }),
  );
}

export async function buildToday(get: Get, userId: number, now = Date.now()): Promise<TodayData> {
  const dayEnd = chicagoDayEnd(now);
  const recent = await get<{ leads?: Lead[] }>(`/v1.0/leads?assignedUserId=${userId}&limit=100`);
  const recentLeads = (recent?.leads ?? []).filter(l => l.stage !== "Deleted");
  const newLeads = recentLeads
    .map(toLead)
    .filter(l => (l.at ?? 0) >= now - NEW_LEAD_HOURS * HOUR)
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0));

  const hot: Lead[] = [];
  for (const stage of HOT_STAGES) {
    const b = await get<{ leads?: Lead[] }>(`/v1.0/leads?assignedUserId=${userId}&stage=${encodeURIComponent(stage)}&limit=100`);
    hot.push(...(b?.leads ?? []));
  }

  const newIds = new Set(newLeads.map(l => l.leadId));
  const byId = new Map<string, Lead>();
  for (const l of [...recentLeads.filter(l => newIds.has(String(l.leadId))), ...hot]) byId.set(String(l.leadId), l);
  const leads = [...byId.values()].slice(0, MAX_LEADS);

  const followUps: TodayTask[] = [];
  const appointments: TodayTask[] = [];
  let olderOverdue = 0;
  await pool(leads, 6, async l => {
    let tasks: Task[] = [];
    try {
      tasks = (await get<{ tasks?: Task[] }>(`/v2.0/tasks?leadId=${l.leadId}`))?.tasks ?? [];
    } catch {
      return; // one lead's tasks failing shouldn't lose the whole day
    }
    for (const x of tasks) {
      if (x.finishFlag) continue;
      if (x.assignedUserId && x.assignedUserId !== userId) continue;
      const at = loftyTime(x.startAt) ?? loftyTime(x.endAt); // Lofty puts the due time in endAt when there is no start
      if (!at || at > Date.UTC(2100, 0, 1)) continue;
      const isAppt = /appointment|showing/i.test(x.type ?? "") || /\bshowing|\btour\b/i.test(x.content ?? "");
      const task: TodayTask = {
        id: String(x.id),
        leadId: String(l.leadId),
        name: leadName(l),
        phone: l.phones?.[0] || undefined,
        what: (x.content ?? "").split("\n")[0]!.trim().slice(0, 120) || x.type || "Task",
        type: x.type ?? "Task",
        at,
        overdue: at < now,
      };
      if (isAppt) {
        if (at >= now - 3 * HOUR && at <= dayEnd + 2 * DAY) appointments.push(task);
      } else if (at <= dayEnd) {
        if (at >= now - OVERDUE_WINDOW_DAYS * DAY) followUps.push(task);
        else olderOverdue++;
      }
    }
  });
  followUps.sort((a, b) => a.at - b.at);
  appointments.sort((a, b) => a.at - b.at);

  const quietAll = hot
    .filter(l => QUIET_STAGES.has(l.stage ?? ""))
    .filter(l => (loftyTime(l.lastTouch) ?? 0) < now - QUIET_DAYS * DAY)
    .map(l => ({ ...toLead(l), at: loftyTime(l.lastTouch) }))
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0));

  return {
    newLeads: newLeads.slice(0, 15),
    followUps: followUps.slice(0, 25),
    appointments: appointments.slice(0, 15),
    quiet: quietAll.slice(0, 5),
    quietCount: quietAll.length,
    olderOverdue,
    activeLeads: hot.length,
  };
}
