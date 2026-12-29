// Growth Score (was convex/growthScore.ts): scores each agent's real online presence against the
// playbook (growth-score.defs.ts). Plain code, no AI. Agents see their own card; staff see anyone's
// card and the team ranking.
// Not connected yet: Google Business Profile reviews (needs the Google Business Profile API approval).
// Until then every card's Google part shows "not connected" and the staff "match a profile" list is empty.
import { and, eq } from "drizzle-orm";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { esc, hubLink, shell } from "../../integrations/email/layout.js";
import { sendMail } from "../../integrations/email/mailer.js";
import { lofty, matchMember, members } from "../../integrations/lofty/lofty.client.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, forbidden, HttpError } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import { learningProgress, type GrowthData } from "../learning/learning.model.js";
import { getSetting } from "../settings/setting.service.js";
import { loftyToday } from "../today/today.model.js";
import { listAssignableAgents } from "../users/user.service.js";
import { checkInstagram, checkLinks, checkLofty, checkYouTube, type TodayCounts } from "./growth-score.checks.js";
import { igHandle, PROFILES, type ProfileKey, type Score, type Signals, score, ytHandle } from "./growth-score.defs.js";
import { growthPresence, type GrowthPresenceRow } from "./growth-score.model.js";
import { can } from "../../shared/permissions.js";

const DAY = 864e5;
const RECHECK_COOLDOWN_MS = 10 * 60_000;
const CRON_BUDGET_MS = 240_000;
const GBP_KEY = "growth:gbp";
type GbpState = { all: { id: string; title: string; reviewUri?: string }[]; unmatched: { id: string; title: string }[]; invites: number };

type Agent = { name: string; email: string };
const isStaff = (u: AuthUser) => can(u, "growth.manage");
const ms = (d: Date | null | undefined) => d?.getTime() ?? null;
const monthKey = (t: number) => new Date(t).toLocaleDateString("en-CA", { timeZone: "America/Chicago" }).slice(0, 7);
const clean = (s: string | undefined, max: number) => (s ?? "").trim().slice(0, max);

/** Agents with a score: active agents and admins (ops and guests aren't agents). */
async function rosterAgents(): Promise<Agent[]> {
  return (await listAssignableAgents()).filter(a => a.role !== "ops").map(a => ({ name: a.name, email: a.email.toLowerCase() }));
}
const agentOf = async (email: string) => (await rosterAgents()).find(a => a.email === email.toLowerCase()) ?? null;

async function rowFor(email: string) {
  return (await getOrm().select().from(growthPresence).where(eq(growthPresence.email, email.toLowerCase())).limit(1))[0];
}
async function ensureRow(agent: Agent) {
  await getOrm().insert(growthPresence).values({ email: agent.email, name: agent.name }).onConflictDoNothing();
  return (await rowFor(agent.email))!;
}
const patchRow = (email: string, set: Partial<typeof growthPresence.$inferInsert>) =>
  getOrm().update(growthPresence).set(set).where(eq(growthPresence.email, email));

/** The agent's 90-day plan level (1 until they start the plan). */
async function levelFor(email: string) {
  const [r] = await getOrm()
    .select()
    .from(learningProgress)
    .where(and(eq(learningProgress.email, email), eq(learningProgress.program, "growth")))
    .limit(1);
  return (r?.data as GrowthData | undefined)?.level ?? 1;
}

/** Whose card: your own; staff may open anyone's. */
async function targetEmail(actor: AuthUser, agentEmail?: string) {
  if (agentEmail && agentEmail.toLowerCase() !== actor.email.toLowerCase()) {
    if (!isStaff(actor)) throw forbidden("You can only see your own Growth Score.");
    return agentEmail.toLowerCase();
  }
  return actor.email.toLowerCase();
}

function card(r: GrowthPresenceRow | undefined, a: Agent) {
  return {
    name: a.name,
    email: a.email,
    niche: r?.niche ?? "",
    instagram: r?.instagram ?? "",
    youtube: r?.youtube ?? "",
    links: r?.links ?? {},
    zillowReviews: r?.zillowReviews ?? null,
    zillowVerified: r?.zillowVerified ?? false,
    gbpTitle: r?.gbpTitle ?? null,
    gbpClickedAt: ms(r?.gbpClickedAt),
    score: r?.score ?? null,
    signals: r?.signals ?? null,
    history: r?.history ?? [],
    checkedAt: ms(r?.checkedAt),
    // A check that started more than 5 minutes ago died: don't spin forever.
    checking: !!r?.checking && Date.now() - (ms(r.requestedAt) ?? 0) < 5 * 60_000,
  };
}

// ---------- Page ----------

export async function myCard(actor: AuthUser, agentEmail?: string) {
  if (agentEmail && !isStaff(actor) && agentEmail.toLowerCase() !== actor.email.toLowerCase()) return null;
  const email = await targetEmail(actor, agentEmail);
  const agent = await agentOf(email);
  if (!agent) return { none: true as const, isShared: false, isStaff: isStaff(actor) };
  return { none: false as const, isSelf: email === actor.email.toLowerCase(), isStaff: isStaff(actor), ...card(await rowFor(email), agent) };
}

/** Staff ranking (agents never see each other's scores). */
export async function team(actor: AuthUser) {
  if (!isStaff(actor)) return null;
  const rows = new Map((await getOrm().select().from(growthPresence)).map(r => [r.email, r]));
  const list = (await rosterAgents()).map(a => {
    const r = rows.get(a.email);
    const s = r?.score ?? null;
    return {
      name: a.name,
      email: a.email,
      total: s?.total ?? null,
      color: s?.color ?? null,
      parts: s?.parts.map(p => ({ key: p.key, got: p.got, max: p.max })) ?? [],
      topFix: s?.fixes[0]?.title ?? null,
      setUp: !!(r?.niche || r?.instagram || (r?.links && Object.keys(r.links).length)),
      gbp: !!r?.gbpLocation,
      zillowReviews: r?.zillowReviews ?? null,
      zillowVerified: r?.zillowVerified ?? false,
      checkedAt: ms(r?.checkedAt),
      prev: r && r.history.length > 1 ? r.history[r.history.length - 2]!.total : null,
    };
  });
  const gbp = await getSetting<GbpState>(GBP_KEY, { all: [], unmatched: [], invites: 0 });
  return {
    list: list.sort((a, b) => (b.total ?? -1) - (a.total ?? -1) || a.name.localeCompare(b.name)),
    gbp: { unmatched: gbp.unmatched, invites: gbp.invites },
  };
}

export type ProfileInput = { agentEmail?: string; niche?: string; instagram?: string; youtube?: string; links?: Record<string, string>; zillowReviews?: number | null };

/** "My profiles": saves what the agent entered, then checks right away. */
export async function saveProfile(actor: AuthUser, a: ProfileInput) {
  const email = await targetEmail(actor, a.agentEmail);
  const agent = await agentOf(email);
  if (!agent) throw badRequest("Growth Scores are for SpaceMatch agents.");
  const links: Partial<Record<ProfileKey, string>> = {};
  for (const p of PROFILES) {
    const u = clean(a.links?.[p.key], 300);
    if (!u) continue;
    const url = /^https?:\/\//i.test(u) ? u : `https://${u}`;
    if (!p.domain.test(url)) throw badRequest(`${p.label}: that link isn't a ${p.label} address.`);
    links[p.key] = url;
  }
  const z = a.zillowReviews;
  if (z != null && (!Number.isInteger(z) || z < 0 || z > 5000)) throw badRequest("Zillow reviews: enter a whole number.");
  const r = await ensureRow(agent);
  await patchRow(email, {
    name: agent.name,
    niche: clean(a.niche, 200),
    instagram: igHandle(a.instagram),
    youtube: ytHandle(a.youtube),
    links,
    zillowReviews: z ?? null,
    ...(r.zillowReviews !== (z ?? null) ? { zillowVerified: false } : {}),
    updatedAt: new Date(),
  });
  await runCheck(agent);
  return { ok: true };
}

/** "Check again": at most once per 10 minutes. */
export async function recheck(actor: AuthUser, agentEmail?: string) {
  const email = await targetEmail(actor, agentEmail);
  const agent = await agentOf(email);
  if (!agent) throw badRequest("Growth Scores are for SpaceMatch agents.");
  const r = await ensureRow(agent);
  if (Date.now() - (ms(r.requestedAt) ?? 0) < RECHECK_COOLDOWN_MS) throw new HttpError(429, "too_soon", "Checked a few minutes ago. Try again in 10 minutes.");
  await runCheck(agent);
  return { ok: true };
}

/** Agent tapped "I added team@ as Manager": remembered so staff know to accept the invite. */
export async function gbpInvited(actor: AuthUser) {
  const agent = await agentOf(actor.email);
  if (!agent) return { ok: true };
  await ensureRow(agent);
  await patchRow(agent.email, { gbpClickedAt: new Date() });
  return { ok: true };
}

/** Staff: match a Business Profile to an agent, or verify a Zillow count. */
export async function staffSet(actor: AuthUser, a: { agentEmail: string; gbpLocation?: string; zillowVerified?: boolean }) {
  if (!isStaff(actor)) throw forbidden("Staff only.");
  const agent = await agentOf(a.agentEmail);
  if (!agent) throw badRequest("Unknown agent.");
  await ensureRow(agent);
  if (a.zillowVerified !== undefined) await patchRow(agent.email, { zillowVerified: a.zillowVerified });
  if (a.gbpLocation !== undefined) {
    const loc = (await getSetting<GbpState>(GBP_KEY, { all: [], unmatched: [], invites: 0 })).all.find(l => l.id === a.gbpLocation);
    if (a.gbpLocation && !loc) throw badRequest("That Business Profile isn't visible to team@ yet.");
    await patchRow(agent.email, { gbpLocation: a.gbpLocation || null, gbpTitle: loc?.title ?? null, gbpReviewUri: loc?.reviewUri ?? null });
    await runCheck(agent);
  }
  return { ok: true };
}

// ---------- The check ----------

/** Lofty part, read-only: null when Lofty isn't connected or the agent isn't a member. */
async function loftySignals(agent: Agent, now: number): Promise<Signals["lofty"]> {
  if (!config.lofty.isConfigured) return null;
  const [t] = await getOrm().select().from(loftyToday).where(eq(loftyToday.agentEmail, agent.email)).limit(1);
  const id = t?.loftyUserId ?? matchMember(await members(), agent.email, agent.name);
  if (!id) return null;
  const fresh = t?.data && (t.updatedAt?.getTime() ?? 0) > now - 3 * DAY ? (t.data as TodayCounts) : null;
  return checkLofty(path => lofty(path), id, fresh, now);
}

/** Checks one agent now and stores signals + score + this month's history point. */
export async function runCheck(agent: Agent) {
  const r = await ensureRow(agent);
  const now = Date.now();
  await patchRow(agent.email, { checking: true, requestedAt: new Date(now) });
  try {
    const prev = r.signals;
    const notes: string[] = [];
    const keep = <K extends "instagram" | "youtube" | "lofty">(k: K, label: string, e: unknown): Signals[K] => {
      logger.warn("growth: check source failed", { agent: agent.email, source: label, error: String(e).slice(0, 200) });
      notes.push(`${label} didn't answer, showing the last result`);
      return prev ? prev[k] : null;
    };
    const [instagram, youtube, links] = await Promise.all([
      checkInstagram(r.instagram ?? "", now).catch(e => keep("instagram", "Instagram", e)),
      checkYouTube(r.youtube ?? "", now).catch(e => keep("youtube", "YouTube", e)),
      checkLinks(r.links ?? {}),
    ]);
    let loftyS: Signals["lofty"] = null;
    try {
      loftyS = await loftySignals(agent, now);
      if (!loftyS) notes.push(config.lofty.isConfigured ? "Not found in Lofty" : "Lofty isn't connected yet");
    } catch (e) {
      loftyS = keep("lofty", "Lofty", e);
    }
    // Google Business Profile reviews: not connected until the Google API approval (see top of file).
    const google: Signals["google"] = { ok: false, reason: "not_connected" };
    // Auto-checked profiles count as live.
    if (instagram?.ok) links.instagram = "live";
    if (youtube?.ok) links.youtube = "live";

    const signals: Signals = { checkedAt: now, instagram, youtube, google, lofty: loftyS, links, notes };
    const s: Score = score(
      {
        niche: r.niche ?? undefined,
        instagram: r.instagram ?? undefined,
        youtube: r.youtube ?? undefined,
        links: r.links ?? undefined,
        zillowReviews: r.zillowReviews ?? undefined,
        zillowVerified: r.zillowVerified,
      },
      signals,
      await levelFor(agent.email),
    );
    const m = monthKey(now);
    const history = [...r.history.filter(h => h.month !== m), { month: m, total: s.total }].slice(-12);
    await patchRow(agent.email, { signals, score: s, total: s.total, history, checkedAt: new Date(now), checking: false });
    return { total: s.total, measured: s.measured, notes };
  } catch (e) {
    await patchRow(agent.email, { checking: false });
    throw e;
  }
}

/** Cron "growth-check" (Mondays): every agent not checked in the last 6 days, stalest first, inside a time budget. */
export async function checkAll() {
  const started = Date.now();
  const rows = new Map((await getOrm().select().from(growthPresence)).map(r => [r.email, r]));
  const due = (await rosterAgents())
    .filter(a => (ms(rows.get(a.email)?.checkedAt) ?? 0) < started - 6 * DAY)
    .sort((a, b) => (ms(rows.get(a.email)?.checkedAt) ?? 0) - (ms(rows.get(b.email)?.checkedAt) ?? 0));
  const out = { due: due.length, checked: 0, failed: 0, leftForNextRun: 0 };
  for (const a of due) {
    if (Date.now() - started > CRON_BUDGET_MS) {
      out.leftForNextRun++;
      continue;
    }
    try {
      await runCheck(a);
      out.checked++;
    } catch (e) {
      out.failed++;
      logger.warn("growth: check failed", { agent: a.email, error: String(e).slice(0, 200) });
    }
  }
  return out;
}

// ---------- Monthly emails (first Monday; off unless GROWTH_EMAILS=on) ----------

const COLOR_HEX = { red: "#c0392b", yellow: "#b7950b", green: "#1e8449" } as const;

function agentCardHtml(name: string, setUp: boolean, s: Score | null, prev: number | null, month: string) {
  const first = esc(name.split(" ")[0] ?? "");
  const url = hubLink("/growth");
  if (!s || !setUp) {
    return {
      subject: "Your Growth Score is waiting: 3 minutes to set up",
      html: shell(
        `${first}, your Growth Score is empty`,
        `<p style="font-size:15px;line-height:1.5;margin:0 0 10px">The Hub now scores your online presence against the 90-day plan: Instagram, YouTube, Google reviews, profile links and Lofty follow-up. You get a score out of 100 and your top 3 fixes.</p>
        <p style="font-size:15px;line-height:1.5;margin:0 0 10px">Yours is blank because <b>My profiles</b> isn't filled in yet. It takes about 3 minutes: your niche sentence, Instagram and YouTube handles, profile links and Zillow review count.</p>
        <p style="font-size:13px;color:#6b665d;margin:0">Only you and the team leads can see your card.</p>`,
        { href: url, label: "Fill in My profiles" },
      ),
    };
  }
  const delta = prev !== null ? `<span style="font-size:13px;color:#6b665d"> · ${s.total - prev >= 0 ? "+" : ""}${s.total - prev} vs last month</span>` : "";
  const partial = s.measured < 100 ? `<p style="font-size:12px;color:#6b665d;margin:4px 0 0">Based on ${s.measured} of 100 points; some sources couldn't be checked this time.</p>` : "";
  const parts = s.parts
    .map(p => {
      const pct = p.got === null ? 0 : Math.round((p.got / p.max) * 100);
      const bar = p.got === null ? "#d6d1c8" : pct >= 70 ? COLOR_HEX.green : pct >= 40 ? COLOR_HEX.yellow : COLOR_HEX.red;
      return `<tr>
        <td style="padding:8px 10px;border-bottom:1px solid #eee;font-size:13px;width:38%;vertical-align:top"><b>${p.key}</b> · ${esc(p.label)}</td>
        <td style="padding:8px 10px;border-bottom:1px solid #eee;vertical-align:top">
          <div style="background:#eee;border-radius:4px;height:8px;width:100%"><div style="background:${bar};border-radius:4px;height:8px;width:${pct}%"></div></div>
          <div style="font-size:12px;color:#6b665d;margin-top:4px">${p.got === null ? "Not checked" : `${Math.round(p.got)}/${p.max}`}${p.detail[0] ? ` · ${esc(p.detail[0])}` : ""}</div>
        </td></tr>`;
    })
    .join("");
  const fixes = s.fixes
    .slice(0, 3)
    .map((f, i) => {
      const link = f.playbookItem ? `${url}#growth-item-${f.playbookItem}` : f.hubLink ? hubLink(f.hubLink.to) : url;
      const label = f.playbookItem ? "Open the playbook step" : (f.hubLink?.label ?? "Open the Hub");
      return `<div style="background:#fff;border-radius:10px;padding:14px 16px;margin:0 0 10px">
        <div style="font-size:15px;margin:0 0 4px"><b>${i + 1}. ${esc(f.title)}</b> <span style="color:${COLOR_HEX.green};font-size:13px;font-weight:700">+${Math.round(f.lost)} pts</span></div>
        <div style="font-size:13px;color:#3d3a35;margin:0 0 6px">${esc(f.why)}</div>
        <ol style="font-size:13px;color:#3d3a35;margin:0 0 6px;padding-left:18px">${f.steps.slice(0, 4).map(x => `<li style="margin:0 0 2px">${esc(x)}</li>`).join("")}</ol>
        <a href="${link}" style="font-size:13px;color:#9C7434;font-weight:700">${esc(label)} →</a>
      </div>`;
    })
    .join("");
  return {
    subject: `Your Growth Score for ${month}: ${s.total}/100`,
    html: shell(
      `${first}, your Growth Score: ${s.total}`,
      `<p style="font-size:30px;margin:0;color:${COLOR_HEX[s.color]}"><b>${s.total}</b><span style="font-size:15px;color:#6b665d">/100</span>${delta}</p>
      ${partial}
      <table style="width:100%;border-collapse:collapse;background:#fff;border-radius:10px;margin:14px 0 18px">${parts}</table>
      ${fixes ? `<p style="font-size:15px;margin:0 0 8px"><b>Your top fixes this month</b></p>${fixes}` : `<p style="font-size:15px">No fixes this month. Keep the pace.</p>`}
      <p style="font-size:12px;color:#6b665d;margin:12px 0 0">Checked from your real Instagram, YouTube, Google reviews, profile links and Lofty. Followers aren't scored. Only you and the team leads see your card.</p>`,
      { href: url, label: "Open my score card" },
    ),
  };
}

/** Cron "growth-email" (Mondays; sends only on the first Monday of the month): ranking to Michael + each agent's card. */
export async function monthlyEmail() {
  if (!config.growth.emails) return { skipped: "GROWTH_EMAILS is off" };
  const day = Number(new Date().toLocaleDateString("en-US", { timeZone: "America/Chicago", day: "numeric" }));
  if (day > 7) return { skipped: "not the first Monday" };
  const rows = new Map((await getOrm().select().from(growthPresence)).map(r => [r.email, r]));
  const agents = (await rosterAgents()).map(a => {
    const r = rows.get(a.email);
    return {
      ...a,
      s: r?.score ?? null,
      prev: r && r.history.length > 1 ? r.history[r.history.length - 2]!.total : null,
      setUp: !!(r?.niche || r?.instagram),
    };
  });
  const scored = agents.filter(r => r.s).sort((a, b) => b.s!.total - a.s!.total);
  const notSetUp = agents.filter(r => !r.setUp).map(r => r.name);
  const avg = scored.length ? Math.round(scored.reduce((x, r) => x + r.s!.total, 0) / scored.length) : 0;
  const line = (r: (typeof scored)[number]) => `<tr>
      <td style="padding:8px 10px;border-bottom:1px solid #eee;font-size:14px"><b>${esc(r.name)}</b></td>
      <td style="padding:8px 10px;border-bottom:1px solid #eee;font-size:15px;text-align:center;color:${COLOR_HEX[r.s!.color]}"><b>${r.s!.total}</b>${r.prev !== null ? `<br><span style="font-size:11px;color:#6b665d">${r.s!.total - r.prev >= 0 ? "+" : ""}${r.s!.total - r.prev} vs last</span>` : ""}</td>
      <td style="padding:8px 10px;border-bottom:1px solid #eee;font-size:13px;color:#3d3a35">${esc(r.s!.fixes[0]?.title ?? "")}</td></tr>`;
  const count = (c: Score["color"]) => scored.filter(r => r.s!.color === c).length;
  const body = `
      <p style="font-size:15px;margin:0 0 6px">Team average <b>${avg}</b> · ${count("green")} green, ${count("yellow")} yellow, ${count("red")} red.</p>
      <p style="font-size:13px;color:#6b665d;margin:0 0 14px">Checked from their real Instagram, YouTube, profile links and Lofty. Followers are not scored.</p>
      <table style="width:100%;border-collapse:collapse;background:#fff"><tr><th style="text-align:left;padding:8px 10px;font-size:12px;color:#6b665d">Agent</th><th style="padding:8px 10px;font-size:12px;color:#6b665d">Score</th><th style="text-align:left;padding:8px 10px;font-size:12px;color:#6b665d">#1 fix</th></tr>${scored.map(line).join("")}</table>
      ${notSetUp.length ? `<p style="font-size:13px;margin:14px 0 0"><b>Haven't filled in My profiles (${notSetUp.length}):</b> ${esc(notSetUp.join(", "))}</p>` : ""}`;
  const month = new Date().toLocaleDateString("en-US", { timeZone: "America/Chicago", month: "long", year: "numeric" });
  const url = hubLink("/growth");
  await sendMail({
    to: config.growth.reportTo,
    subject: `Agent Growth Scores, ${month}: team average ${avg}`,
    text: `Growth Scores ${month}: team average ${avg}.\n${url}`,
    html: shell(`Growth Scores · ${month}`, body, { href: url, label: "Open the scores" }),
    tag: "growth.monthly",
  });
  const shortMonth = new Date().toLocaleDateString("en-US", { timeZone: "America/Chicago", month: "long" });
  let cards = 0;
  for (const a of agents) {
    const { subject, html } = agentCardHtml(a.name, a.setUp, a.s, a.prev, shortMonth);
    const r = await sendMail({ to: a.email, subject, text: `${subject}\n${url}`, html, tag: "growth.agent-card" });
    if (r.status !== "failed") cards++;
  }
  return { sent: config.growth.reportTo, agents: scored.length, cards };
}
