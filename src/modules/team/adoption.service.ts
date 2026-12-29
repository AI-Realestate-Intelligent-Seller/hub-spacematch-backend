// Adoption scoreboard (was convex/adoption.ts): who opened the Hub and what they used, per Chicago week (Mon–Sun),
// plus a Monday email to Michael. Signals: page visits (hub_activity), sign-ins and session refreshes, and rows
// people created. Plain code, no AI.
import { gte, sql } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { esc, hubLink, shell } from "../../integrations/email/layout.js";
import { sendMail } from "../../integrations/email/mailer.js";
import type { AuthUser } from "../../types/auth.js";
import { forbidden } from "../../utils/http-error.js";
import { adOrders } from "../ad-orders/ad-order.model.js";
import { sessions } from "../auth/auth.model.js";
import { cmaRequests } from "../cma/cma.model.js";
import { feedback } from "../feedback/feedback.model.js";
import { formSubmissions } from "../forms/form.model.js";
import { helpRequests } from "../help/help.model.js";
import { listingMetrics, listings } from "../listings/listing.model.js";
import { mailCampaigns } from "../mailers/mailer.model.js";
import { reelOrders } from "../reel-studio/reel.model.js";
import { users } from "../users/user.model.js";
import { vendors } from "../vendors/vendor.model.js";
import { whyLinks } from "../why/why.model.js";
import { hubActivity } from "./team.model.js";
import { can } from "../../shared/permissions.js";

const TZ = "America/Chicago";
const DAY = 864e5;
export const REPORT_TO = "michael@spacematchinc.com";
const SHARED = ["team@spacematchinc.com"];
// Team accounts only (the allowed sign-up domains: @spacematchinc.com in production).
const isCompany = (e: string) => config.auth.allowedEmailDomains.includes(e.split("@")[1] ?? "");

// Page path → area labels (kept in sync with frontend src/lib/adoptionAreas.ts).
export const AREAS = [
  "Home", "CMA", "Forms", "Inbox", "Listings", "Vendors", "100% rentals", "Why SpaceMatch", "Mailers", "Seller lists",
  "Decks & guides", "Templates", "Playbooks", "Academy", "Growth", "B-roll", "My videos", "Reel Studio",
  "Ad orders", "Help", "Feedback", "Announcements", "Guide", "Market myself", "Muse coach", "Settings",
] as const;
const AREA_SET = new Set<string>(AREAS);

type ActionDef = { key: string; label: string; table: PgTable; email: AnyPgColumn; at: AnyPgColumn };
const ACTIONS: ActionDef[] = [
  { key: "cma", label: "CMAs requested", table: cmaRequests, email: cmaRequests.submittedByEmail, at: cmaRequests.createdAt },
  { key: "clientForms", label: "Client forms in", table: formSubmissions, email: formSubmissions.agentEmail, at: formSubmissions.createdAt },
  { key: "listings", label: "Listings added", table: listings, email: listings.agentEmail, at: listings.createdAt },
  { key: "numbers", label: "Weekly numbers", table: listingMetrics, email: listingMetrics.enteredByEmail, at: listingMetrics.createdAt },
  { key: "why", label: "Why links", table: whyLinks, email: whyLinks.createdByEmail, at: whyLinks.createdAt },
  { key: "mailers", label: "Mailer campaigns", table: mailCampaigns, email: mailCampaigns.createdByEmail, at: mailCampaigns.createdAt },
  { key: "help", label: "Help requests", table: helpRequests, email: helpRequests.fromEmail, at: helpRequests.createdAt },
  { key: "feedback", label: "Feedback", table: feedback, email: feedback.fromEmail, at: feedback.createdAt },
  { key: "adOrders", label: "Ad orders", table: adOrders, email: adOrders.orderedByEmail, at: adOrders.createdAt },
  { key: "reels", label: "Reel requests", table: reelOrders, email: reelOrders.owner, at: reelOrders.createdAt },
  { key: "vendors", label: "Vendors added", table: vendors, email: vendors.addedByEmail, at: vendors.createdAt },
];
export const ACTION_META = ACTIONS.map(a => ({ key: a.key, label: a.label }));

// ── Chicago calendar ──
function ctParts(t: number) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: TZ, year: "numeric", month: "numeric", day: "numeric", weekday: "short", timeZoneName: "shortOffset" });
  const p = Object.fromEntries(f.formatToParts(new Date(t)).map(x => [x.type, x.value]));
  const off = Number((p.timeZoneName ?? "GMT-6").replace("GMT", "") || "0");
  const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday ?? "");
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), wd, off };
}
export const ctDay = (t: number) => {
  const { y, m, d } = ctParts(t);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
};
const ctMidnight = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) - ctParts(Date.UTC(y, m - 1, d, 12)).off * 36e5;
export function weekStartOf(t: number) {
  const { y, m, d, wd } = ctParts(t);
  const dt = new Date(Date.UTC(y, m - 1, d - ((wd + 6) % 7)));
  return ctMidnight(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}
const nextWeek = (ws: number) => weekStartOf(ws + 8 * DAY);
const fmtDay = (t: number) => new Intl.DateTimeFormat("en-US", { timeZone: TZ, month: "short", day: "numeric" }).format(new Date(t));
const HUB_LAUNCH = Date.UTC(2026, 9, 12, 5);

// ── Page visits ──
export async function ping(actor: AuthUser, area: string) {
  const email = actor.email.toLowerCase();
  if (!AREA_SET.has(area) || !isCompany(email)) return;
  const now = new Date();
  await getOrm().insert(hubActivity).values({ email, day: ctDay(now.getTime()), area, count: 1, firstAt: now, lastAt: now })
    .onConflictDoUpdate({ target: [hubActivity.email, hubActivity.day, hubActivity.area], set: { count: sql`${hubActivity.count} + 1`, lastAt: now } });
}

// ── Scoreboard ──
type Role = "agent" | "ops" | "shared" | "other";
type Person = {
  email: string; name: string; role: Role; everSignedIn: boolean; lastSeen: number | null; days: string[];
  areas: Record<string, number>; actions: Record<string, number>; actionTotal: number; status: "active" | "opened" | "away" | "never";
};
type Base = {
  people: { email: string; name: string; role: Role; removed: boolean; lastLogin: number | null }[];
  signals: { email: string; at: number }[];
  activity: { email: string; day: string; area: string; count: number; firstAt: number; lastAt: number }[];
  actions: Record<string, { email: string; at: number }[]>;
};

async function loadBase(from: number): Promise<Base> {
  const db = getOrm();
  const since = new Date(from);
  const [people, sess, activity, ...acts] = await Promise.all([
    db.select({ id: users.id, email: users.email, name: users.name, role: users.role, status: users.status, lastLoginAt: users.lastLoginAt }).from(users),
    db.select({ userId: sessions.userId, createdAt: sessions.createdAt, updatedAt: sessions.updatedAt }).from(sessions),
    db.select().from(hubActivity).where(gte(hubActivity.lastAt, since)),
    ...ACTIONS.map(a => db.select({ email: a.email, at: a.at }).from(a.table).where(gte(a.at, since))),
  ]);
  const emailOf = new Map(people.map(p => [p.id, p.email.toLowerCase()]));
  const role = (r: string, e: string): Role => (SHARED.includes(e) ? "shared" : r === "ops" ? "ops" : r === "agent" || r === "admin" ? "agent" : "other");
  return {
    people: people.map(p => ({ email: p.email.toLowerCase(), name: p.name, role: role(p.role, p.email.toLowerCase()), removed: p.status === "removed", lastLogin: p.lastLoginAt?.getTime() ?? null })),
    // Sign-ins (session created) and app opens (sessions refresh at most daily while in use).
    signals: sess.flatMap(s => {
      const e = emailOf.get(s.userId);
      return e ? [{ email: e, at: s.createdAt.getTime() }, { email: e, at: s.updatedAt.getTime() }] : [];
    }),
    activity: activity.map(r => ({ ...r, firstAt: r.firstAt.getTime(), lastAt: r.lastAt.getTime() })),
    actions: Object.fromEntries(ACTIONS.map((a, i) => [a.key, (acts[i] as { email: string | null; at: Date }[])
      .flatMap(r => (r.email ? [{ email: r.email.toLowerCase(), at: r.at.getTime() }] : []))])),
  };
}

function buildWeek(base: Base, ws: number) {
  const we = nextWeek(ws);
  const removed = new Set(base.people.filter(p => p.removed).map(p => p.email));
  const known = new Map(base.people.map(p => [p.email, p]));
  const people = new Map<string, Person>();
  const person = (email: string): Person | null => {
    const e = email.toLowerCase();
    if (!isCompany(e) || removed.has(e)) return null;
    let p = people.get(e);
    if (!p) {
      const k = known.get(e);
      p = {
        email: e, name: k?.role === "shared" ? "Shared team login (team@)" : k?.name ?? e.split("@")[0]!, role: k?.role ?? "other",
        everSignedIn: false, lastSeen: null, days: [], areas: {}, actions: {}, actionTotal: 0, status: "never",
      };
      people.set(e, p);
    }
    return p;
  };
  for (const k of base.people) if (k.role === "agent" || k.role === "ops") person(k.email);

  const seen = (p: Person | null, t: number) => {
    if (!p) return;
    p.everSignedIn = true;
    p.lastSeen = Math.max(p.lastSeen ?? 0, t);
    if (t >= ws && t < we) {
      const d = ctDay(t);
      if (!p.days.includes(d)) p.days.push(d);
    }
  };
  for (const s of base.signals) seen(person(s.email), s.at);
  for (const k of base.people) if (k.lastLogin) seen(person(k.email), k.lastLogin);
  for (const r of base.activity) {
    const p = person(r.email);
    if (!p) continue;
    p.everSignedIn = true;
    p.lastSeen = Math.max(p.lastSeen ?? 0, r.lastAt);
    if (r.lastAt >= ws && r.firstAt < we) {
      if (!p.days.includes(r.day)) p.days.push(r.day);
      p.areas[r.area] = (p.areas[r.area] ?? 0) + r.count;
    }
  }
  for (const a of ACTIONS) {
    for (const r of base.actions[a.key] ?? []) {
      if (r.email === "auto") continue;
      const p = person(r.email);
      if (!p) continue;
      // Client forms are the client's action, not the agent being in the Hub.
      if (r.at < ws || r.at >= we) { if (a.key !== "clientForms") seen(p, r.at); continue; }
      p.actions[a.key] = (p.actions[a.key] ?? 0) + 1;
      p.actionTotal += 1;
      if (a.key !== "clientForms") seen(p, r.at);
    }
  }
  for (const p of people.values()) {
    p.days.sort();
    const did = p.actionTotal - (p.actions.clientForms ?? 0) > 0;
    p.status = did ? "active" : p.days.length ? "opened" : p.everSignedIn ? "away" : "never";
  }
  const rank = { active: 0, opened: 1, away: 2, never: 3 } as const;
  const rows = [...people.values()]
    .filter(p => p.role !== "other" || p.days.length || p.actionTotal)
    .sort((a, b) => rank[a.status] - rank[b.status] || b.days.length - a.days.length || b.actionTotal - a.actionTotal || a.name.localeCompare(b.name));
  const team = rows.filter(p => p.role === "agent");
  const byArea: Record<string, number> = {};
  const areaPeople: Record<string, number> = {};
  const byAction: Record<string, number> = {};
  for (const p of rows) {
    for (const [k, n] of Object.entries(p.areas)) { byArea[k] = (byArea[k] ?? 0) + n; areaPeople[k] = (areaPeople[k] ?? 0) + 1; }
    for (const [k, n] of Object.entries(p.actions)) byAction[k] = (byAction[k] ?? 0) + n;
  }
  return {
    weekStart: ws, weekEnd: we, label: `${fmtDay(ws)} – ${fmtDay(we - 1)}`, inProgress: Date.now() < we,
    trackingSince: base.activity.length ? Math.min(...base.activity.map(r => r.firstAt)) : null,
    rows,
    totals: {
      agents: team.length, inHub: team.filter(p => p.days.length).length, didSomething: team.filter(p => p.status === "active").length,
      neverSignedIn: team.filter(p => p.status === "never").length, byArea, areaPeople, byAction,
    },
  };
}

function trend(base: Base, ws: number, weeks: number) {
  const starts: number[] = [];
  let w = ws;
  for (let i = 0; i < weeks; i++) { starts.unshift(w); w = weekStartOf(w - 3 * DAY); }
  return starts.filter(s => s >= HUB_LAUNCH || s === ws).map(s => {
    const b = buildWeek(base, s);
    return { weekStart: s, label: fmtDay(s), inHub: b.totals.inHub, didSomething: b.totals.didSomething };
  });
}

export async function scoreboard(actor: AuthUser, weekStart?: number) {
  if (!can(actor, "adoption.view")) throw forbidden("The adoption scoreboard is for admins.");
  const current = weekStartOf(Date.now());
  const ws = weekStart ? weekStartOf(weekStart + 3 * DAY) : current;
  const base = await loadBase(weekStartOf(ws - 6 * 7 * DAY));
  return {
    ...buildWeek(base, ws), current, prevWeek: weekStartOf(ws - 3 * DAY), nextWeekStart: ws < current ? nextWeek(ws) : null,
    trend: trend(base, ws, 6), areas: AREAS, actionMeta: ACTION_META,
  };
}

// ── Monday email to Michael (last full week) ──
const STATUS_TXT = { active: "Used it", opened: "Looked only", away: "Not this week", never: "Never signed in" } as const;

export async function mondayEmail(to = REPORT_TO) {
  const ws = weekStartOf(weekStartOf(Date.now()) - 3 * DAY);
  const base = await loadBase(weekStartOf(ws - 4 * 7 * DAY));
  const w = buildWeek(base, ws);
  const tr = trend(base, ws, 4);
  const t = w.totals;
  const label = (k: string) => ACTION_META.find(a => a.key === k)?.label ?? k;
  const agents = w.rows.filter(r => r.role === "agent" || r.role === "ops");
  const cell = "padding:8px 10px;border-bottom:1px solid #eee;font-size:14px";
  const line = (r: Person) => {
    const areas = Object.entries(r.areas).sort((a, b) => b[1] - a[1]).map(([k]) => k).slice(0, 5).join(", ");
    const did = Object.entries(r.actions).map(([k, n]) => `${n} ${label(k).toLowerCase()}`).join(", ");
    return `<tr><td style="${cell}"><b>${esc(r.name)}</b><br><span style="color:#6b665d;font-size:12px">${STATUS_TXT[r.status]}</span></td>
      <td style="${cell};text-align:center">${r.days.length || "–"}</td>
      <td style="${cell};font-size:13px">${esc(areas || "–")}${did ? `<br><span style="color:#9C7434">${esc(did)}</span>` : ""}</td></tr>`;
  };
  const used = agents.filter(r => r.status === "active" || r.status === "opened");
  const away = agents.filter(r => r.status === "away").map(r => r.name);
  const never = agents.filter(r => r.status === "never").map(r => r.name);
  const topAreas = Object.entries(t.areaPeople).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, n]) => `${k} (${n})`).join(", ");
  const shared = w.rows.find(r => r.role === "shared");
  const body = `
    <p style="font-size:15px;margin:0 0 6px"><b>${t.inHub} of ${t.agents}</b> agents opened the Hub · <b>${t.didSomething}</b> did something in it · <b>${t.neverSignedIn}</b> have never signed in.</p>
    <p style="font-size:13px;color:#6b665d;margin:0 0 14px">Most used: ${esc(topAreas || "nothing tracked yet")}<br>Agents in the Hub by week: ${esc(tr.map(x => `${x.label}: ${x.inHub}`).join(" · "))}</p>
    ${used.length ? `<table style="width:100%;border-collapse:collapse;background:#fff"><tr><th style="text-align:left;padding:8px 10px;font-size:12px">Person</th><th style="padding:8px 10px;font-size:12px">Days</th><th style="text-align:left;padding:8px 10px;font-size:12px">Used / did</th></tr>${used.map(line).join("")}</table>` : `<p style="font-size:14px">Nobody used the Hub this week.</p>`}
    ${away.length ? `<p style="font-size:13px;margin:14px 0 0"><b>Not in the Hub this week (${away.length}):</b> ${esc(away.join(", "))}</p>` : ""}
    ${never.length ? `<p style="font-size:13px;margin:8px 0 0"><b>Never signed in (${never.length}):</b> ${esc(never.join(", "))}</p>` : ""}
    ${shared?.days.length ? `<p style="font-size:12px;color:#6b665d;margin:8px 0 0">The shared team@ login was used on ${shared.days.length} day(s); that activity isn't credited to anyone.</p>` : ""}`;
  const subject = `Hub adoption, ${w.label}: ${t.inHub}/${t.agents} agents in, ${t.didSomething} used it`;
  const result = await sendMail({
    to, subject, tag: "adoption.monday",
    text: `${subject}\n${hubLink("/adoption")}`,
    html: shell(`Hub adoption · ${w.label}`, body, { href: hubLink("/adoption"), label: "Open the scoreboard" }),
  });
  if (result.status === "failed") throw new Error(`Adoption email failed: ${result.error}`);
  return { sentTo: to, label: w.label, totals: { inHub: t.inHub, didSomething: t.didSomething, agents: t.agents } };
}
