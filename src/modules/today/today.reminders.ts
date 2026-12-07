// Follow-up reminders from the stored Home "Today" (built from Lofty, read-only; no Lofty calls here).
// - morning(): ~8am Chicago, after the 6am Today refresh. Each agent: follow-ups due today, overdue ones,
//   today's appointments, hot leads gone quiet. Plus a team summary to FOLLOWUP_SUMMARY_TO.
// - afternoon(): ~5pm Chicago, after the 4pm refresh. Only follow-ups due today that are still open.
// Off unless FOLLOWUP_REMINDERS is "push" (phone/browser) or "on" (push + email). People who muted
// "Follow-up reminders" in Profile › Notifications get neither. Each reminder goes out once per day.
import { eq } from "drizzle-orm";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { esc, hubLink, shell, table } from "../../integrations/email/layout.js";
import { sendMail } from "../../integrations/email/mailer.js";
import { logger } from "../../utils/logger.js";
import { mutedFor, notify } from "../notifications/notification.service.js";
import { chicagoDayEnd, type TodayTask } from "./today.lofty.js";
import { loftyToday, type LoftyTodayRow } from "./today.model.js";

const HOUR = 3_600_000;
const DAY = 86_400_000;
/** A day older than this isn't trusted for a reminder (the Lofty refresh must have run first). */
const MORNING_FRESH_MS = 6 * HOUR;
const AFTERNOON_FRESH_MS = 3 * HOUR;

const chicagoDate = (t: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date(t));
const time = (t: number) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" }).format(new Date(t));
const day = (t: number) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric" }).format(new Date(t));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const names = (list: { name: string }[], max = 3) =>
  list.slice(0, max).map(x => x.name).join(", ") + (list.length > max ? ` +${list.length - max}` : "");

export type AgentDay = {
  dueToday: TodayTask[];
  overdue: TodayTask[];
  overdueTotal: number; // includes ones older than the 30-day list
  appointments: TodayTask[];
  quiet: { name: string; phone?: string; at?: number }[];
  quietCount: number;
};

/** Splits a stored day into what's due today vs overdue, as of `now` (the day was built earlier). */
export function agentDay(row: LoftyTodayRow, now: number): AgentDay | null {
  const d = row.data;
  if (!d) return null;
  const dayEnd = chicagoDayEnd(now);
  const dayStart = dayEnd - DAY + 1;
  const dueToday = d.followUps.filter(t => t.at >= dayStart && t.at <= dayEnd);
  const overdue = d.followUps.filter(t => t.at < dayStart);
  return {
    dueToday,
    overdue,
    overdueTotal: overdue.length + d.olderOverdue,
    appointments: d.appointments.filter(t => t.at >= now - HOUR && t.at <= dayEnd),
    quiet: d.quiet,
    quietCount: d.quietCount,
  };
}

const isFresh = (row: LoftyTodayRow, now: number, maxAge: number) => {
  const at = row.updatedAt?.getTime() ?? 0;
  return now - at <= maxAge && chicagoDate(at) === chicagoDate(now);
};

// ---------- the messages ----------

export function morningMessage(a: AgentDay) {
  const parts = [
    a.dueToday.length && plural(a.dueToday.length, "follow-up"),
    a.overdueTotal && `${a.overdueTotal} overdue`,
    a.appointments.length && plural(a.appointments.length, "appointment"),
  ].filter(Boolean);
  const title = parts.length ? `Today: ${parts.join(" · ")}` : `${plural(a.quietCount, "hot lead")} gone quiet`;
  const who = [...a.overdue, ...a.dueToday];
  const body = [
    who.length ? `Call ${names(who)}` : "",
    a.quietCount ? `${plural(a.quietCount, "hot lead")} quiet 14+ days${who.length ? "" : `: ${names(a.quiet)}`}` : "",
  ].filter(Boolean).join(" · ");
  return { title, body: body || "Open the Hub for today's list", url: "/" };
}

export function afternoonMessage(a: AgentDay) {
  return {
    title: `Still open today: ${plural(a.dueToday.length, "follow-up")}`,
    body: `${names(a.dueToday)} · mark them done in Lofty once they're handled`,
    url: "/",
  };
}

const taskRows = (list: TodayTask[], when: (t: TodayTask) => string) =>
  list.slice(0, 15).map(t => [`${t.name} · ${when(t)}`, [t.what, t.phone].filter(Boolean).join("\n")] as [string, string]);

function morningEmail(agentName: string, a: AgentDay) {
  const first = agentName.split(" ")[0] || agentName;
  const section = (title: string, rows: [string, string][]) => (rows.length ? `<h3 style="font-size:15px;margin:18px 0 0">${esc(title)}</h3>${table(rows)}` : "");
  const html = shell(
    `Good morning, ${first}`,
    `<p style="margin:0 0 6px">Here's your follow-up list for today, from Lofty.</p>` +
      section(`Overdue (${a.overdueTotal})`, taskRows(a.overdue, t => `due ${day(t.at)}`)) +
      (a.overdueTotal > a.overdue.length ? `<p style="color:#6b665d;font-size:13px;margin:0">Plus ${a.overdueTotal - a.overdue.length} older than 30 days.</p>` : "") +
      section(`Due today (${a.dueToday.length})`, taskRows(a.dueToday, t => time(t.at))) +
      section(`Appointments today (${a.appointments.length})`, taskRows(a.appointments, t => time(t.at))) +
      section(
        `Hot leads quiet 14+ days (${a.quietCount})`,
        a.quiet.map(l => [l.name, [l.at ? `last touch ${day(l.at)}` : "", l.phone ?? ""].filter(Boolean).join("\n")] as [string, string]),
      ),
    { href: hubLink("/"), label: "Open today in the Hub" },
  );
  const m = morningMessage(a);
  return { subject: m.title, text: `${m.title}\n${m.body}\n${hubLink("/")}`, html };
}

function afternoonEmail(a: AgentDay) {
  const m = afternoonMessage(a);
  const html = shell(
    m.title,
    `<p style="margin:0 0 6px">These were due today and are still open in Lofty.</p>${table(taskRows(a.dueToday, t => time(t.at)))}` +
      `<p style="color:#6b665d;font-size:13px">Already done? Mark the task complete in Lofty and it drops off.</p>`,
    { href: hubLink("/"), label: "Open today in the Hub" },
  );
  return { subject: m.title, text: `${m.title}\n${m.body}\n${hubLink("/")}`, html };
}

// ---------- sending ----------

type Kind = "morning" | "afternoon";

async function send(kind: Kind, now = Date.now()) {
  if (!config.followUps.push) return { skipped: "FOLLOWUP_REMINDERS is off" };
  const today = chicagoDate(now);
  const rows = (await getOrm().select().from(loftyToday)).filter(r => r.data && r.loftyUserId);
  const muted = await mutedFor(rows.map(r => r.agentEmail), "followups");
  const out = { agents: rows.length, sent: 0, nothingDue: 0, stale: 0, already: 0, muted: 0 };
  const team: { name: string; a: AgentDay }[] = [];

  for (const row of rows) {
    const a = agentDay(row, now);
    if (!a) continue;
    if (kind === "morning") team.push({ name: row.agentName, a });
    if ((kind === "morning" ? row.remindedMorning : row.remindedAfternoon) === today) {
      out.already++;
      continue;
    }
    if (!isFresh(row, now, kind === "morning" ? MORNING_FRESH_MS : AFTERNOON_FRESH_MS)) {
      out.stale++;
      continue;
    }
    const due = kind === "morning" ? a.dueToday.length + a.overdueTotal + a.appointments.length + a.quietCount : a.dueToday.length;
    if (!due) {
      out.nothingDue++;
      continue;
    }
    if (muted.has(row.agentEmail)) {
      out.muted++;
      continue;
    }
    try {
      await notify(row.agentEmail, "followups", kind === "morning" ? morningMessage(a) : afternoonMessage(a), 6 * 3600);
      if (config.followUps.email) {
        const mail = kind === "morning" ? morningEmail(row.agentName, a) : afternoonEmail(a);
        await sendMail({ to: row.agentEmail, ...mail, tag: `followups.${kind}` });
      }
      await getOrm().update(loftyToday)
        .set(kind === "morning" ? { remindedMorning: today } : { remindedAfternoon: today })
        .where(eq(loftyToday.agentEmail, row.agentEmail));
      out.sent++;
    } catch (e) {
      logger.warn("follow-up reminder failed", { kind, agent: row.agentEmail, error: String(e).slice(0, 300) });
    }
  }

  // Once a day: a repeat run finds every agent already reminded.
  if (kind === "morning" && !out.already) await teamSummary(team, today).catch(e => logger.warn("follow-up team summary failed", { error: String(e) }));
  return out;
}

/** Morning summary for Michael (FOLLOWUP_SUMMARY_TO): who has the most overdue, due today, quiet. */
async function teamSummary(team: { name: string; a: AgentDay }[], today: string) {
  const to = config.followUps.summaryTo;
  const busy = team
    .filter(t => t.a.overdueTotal + t.a.dueToday.length + t.a.quietCount > 0)
    .sort((x, y) => y.a.overdueTotal - x.a.overdueTotal || y.a.dueToday.length - x.a.dueToday.length);
  if (!to.length || !busy.length) return;
  const overdue = busy.reduce((n, t) => n + t.a.overdueTotal, 0);
  const dueToday = busy.reduce((n, t) => n + t.a.dueToday.length, 0);
  const title = `Team follow-ups: ${overdue} overdue · ${dueToday} due today`;
  const top = busy.filter(t => t.a.overdueTotal).slice(0, 3).map(t => `${t.name} ${t.a.overdueTotal}`).join(", ");
  await notify(to, "followups", { title, body: top ? `Most overdue: ${top}` : "Nothing overdue. Open the team view.", url: "/" }, 6 * 3600);
  if (!config.followUps.email) return;
  const muted = await mutedFor(to, "followups");
  const html = shell(
    title,
    `<p style="margin:0 0 6px">Every agent's follow-ups from Lofty this morning (${esc(today)}), most overdue first.</p>` +
      table(busy.map(t => [t.name, `${t.a.overdueTotal} overdue · ${t.a.dueToday.length} due today · ${t.a.quietCount} quiet hot leads`])),
    { href: hubLink("/"), label: "Open the team view" },
  );
  for (const email of to.filter(e => !muted.has(e))) {
    await sendMail({ to: email, subject: title, text: `${title}\n${hubLink("/")}`, html, tag: "followups.team" });
  }
}

export const morning = () => send("morning");
export const afternoon = () => send("afternoon");
