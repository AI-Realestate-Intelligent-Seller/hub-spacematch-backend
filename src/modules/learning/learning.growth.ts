// 90-day plan, 2026-11-26 upgrade (ported from Viktor's convex/growth.ts): this-week view, Home card,
// auto-checks from Hub data, "Help me with this" requests, staff Help mode, printed week, Monday email.
// Progress lives in learning_progress (program "growth"); help marks and requests sit in its JSON data.
// Stored checks are never rewritten: auto-checks are computed on read, and a toggle only moves one id.
import { randomUUID } from "node:crypto";
import { and, count, eq, inArray } from "drizzle-orm";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { esc, hubLink, shell } from "../../integrations/email/layout.js";
import { sendMail } from "../../integrations/email/mailer.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, forbidden, notFound } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import { growthPresence } from "../growth-score/growth-score.model.js";
import { agentMarketing, reviewRequests } from "../market-me/market-me.model.js";
import { notify } from "../notifications/notification.service.js";
import { openHouses } from "../open-houses/open-house.model.js";
import { getSetting, setSetting } from "../settings/setting.service.js";
import { users } from "../users/user.model.js";
import { GROWTH_ITEM_IDS, GROWTH_LEVELS, GROWTH_WEEKS } from "./growth.defs.js";
import { type AutoState, applyCheck, computePlan, planStart } from "./growth.plan.js";
import { type GrowthData, type GrowthHelpRequest, learningProgress, type LearningRow } from "./learning.model.js";
import { can } from "../../shared/permissions.js";

type Person = { name: string; email: string; phone: string | null; role: string; createdAt: Date };
type GrowthRow = LearningRow & { data: GrowthData };

const isStaff = (a: AuthUser) => can(a, "learning.manage");
const lc = (s: string) => s.trim().toLowerCase();
const first = (name: string) => name.split(" ")[0] || name;
const mailKey = (email: string) => `growthMail:${email}`;

/** Agents (and brokers/admins) who have a plan: the same roster as the team views. */
async function roster(): Promise<Person[]> {
  const rows = await getOrm()
    .select({ name: users.name, email: users.email, phone: users.phone, role: users.role, createdAt: users.createdAt })
    .from(users)
    .where(and(eq(users.status, "active"), inArray(users.role, ["agent", "broker", "admin"])))
    .orderBy(users.name);
  return rows.map(r => ({ ...r, email: lc(r.email) }));
}

async function personByEmail(email: string): Promise<Person | null> {
  const [r] = await getOrm()
    .select({ name: users.name, email: users.email, phone: users.phone, role: users.role, createdAt: users.createdAt, status: users.status })
    .from(users)
    .where(eq(users.email, lc(email)));
  return r && r.status === "active" ? { ...r, email: lc(r.email) } : null;
}

/** Help requests go to ops (Cris, Anthony); admins only when there is no ops person. */
async function helpers(): Promise<{ name: string; email: string }[]> {
  const rows = await getOrm()
    .select({ name: users.name, email: users.email, role: users.role })
    .from(users)
    .where(and(eq(users.status, "active"), inArray(users.role, ["ops", "admin"])));
  const ops = rows.filter(r => r.role === "ops");
  return (ops.length ? ops : rows).map(r => ({ name: r.name, email: lc(r.email) }));
}

async function loadRow(email: string): Promise<GrowthRow | undefined> {
  const [row] = await getOrm().select().from(learningProgress)
    .where(and(eq(learningProgress.email, email), eq(learningProgress.program, "growth")));
  return row as GrowthRow | undefined;
}

/** Write one person's plan data. A new row keeps the day count the page already showed (planStart). */
async function writeRow(email: string, name: string, data: GrowthData, row: GrowthRow | undefined, accountCreated: Date | null) {
  const now = new Date();
  if (row) {
    await getOrm().update(learningProgress).set({ data, updatedAt: now })
      .where(and(eq(learningProgress.email, email), eq(learningProgress.program, "growth")));
    return;
  }
  const startedAt = new Date(planStart(null, accountCreated?.getTime() ?? null));
  await getOrm().insert(learningProgress).values({ email, program: "growth", name, data, startedAt, updatedAt: now })
    .onConflictDoUpdate({ target: [learningProgress.email, learningProgress.program], set: { data, updatedAt: now } });
}

const itemText = (id: string) => {
  for (const w of GROWTH_WEEKS) {
    const it = w.items.find(i => i.id === id);
    if (it) return it.text.replace(/\*\*/g, "");
  }
  const m = id.match(/^week-(\d{1,2})$/);
  const w = m ? GROWTH_WEEKS[Number(m[1]) - 1] : undefined;
  return w ? `Everything in ${w.title.replace(" · ", ": ")}` : null;
};

// ---------- auto-checks: what the Hub already knows an agent did (computed on read, never stored) ----------

export async function autoFor(emailRaw: string): Promise<AutoState> {
  const email = lc(emailRaw);
  const db = getOrm();
  const [[sent], [gp], [mk], [oh]] = await Promise.all([
    db.select({ n: count() }).from(reviewRequests).where(eq(reviewRequests.agentEmail, email)),
    db.select().from(growthPresence).where(eq(growthPresence.email, email)),
    db.select({ areas: agentMarketing.areas }).from(agentMarketing).where(eq(agentMarketing.email, email)),
    db.select({ n: count() }).from(openHouses).where(eq(openHouses.hostEmail, email)),
  ]);
  const out: AutoState = {};
  const nSent = Number(sent?.n ?? 0);
  out.reviews_sent = nSent >= 5
    ? { done: true, note: `${nSent} review requests sent from Google reviews` }
    : { done: false, note: nSent ? `${nSent} of 5 review requests sent` : "" };

  const sig = gp?.signals ?? null;
  const links = sig?.links ?? {};
  const live = (k: keyof typeof links) => links[k] === "live" || links[k] === "entered";
  const g = sig?.google && sig.google.ok ? Number(sig.google.total ?? 0) : 0;
  const z = Number(gp?.zillowReviews ?? 0);
  out.reviews_live = g + z >= 5
    ? { done: true, note: `${g + z} reviews live (Google ${g}, Zillow ${z})` }
    : { done: false, note: g + z ? `${g + z} of 5 reviews live` : "" };
  out.gbp = live("google") ? { done: true, note: "Google Business Profile connected" } : { done: false, note: "" };
  const lp = (["zillow", "realtor", "homes"] as const).filter(live).length;
  out.listing_profiles = lp === 3
    ? { done: true, note: "Zillow, Realtor.com and Homes.com saved on your Growth Score" }
    : { done: false, note: lp ? `${lp} of 3 profiles saved` : "" };
  const bt = (["brokerage", "team"] as const).filter(live).length;
  out.brokerage_team = bt === 2
    ? { done: true, note: "Real and SpaceMatch profiles saved on your Growth Score" }
    : { done: false, note: bt ? "1 of 2 profiles saved" : "" };
  out.youtube = live("youtube") || (sig?.youtube && sig.youtube.ok)
    ? { done: true, note: "YouTube channel found" }
    : { done: false, note: "" };
  out.area = mk?.areas?.length ? { done: true, note: "Area picked in the Market update kit" } : { done: false, note: "" };
  const nOh = Number(oh?.n ?? 0);
  out.open_house = nOh
    ? { done: true, note: `${nOh} open house${nOh === 1 ? "" : "s"} booked on the calendar` }
    : { done: false, note: "" };
  return out;
}

// ---------- the plan page / Home card ----------

/** One person's plan inputs. Own plan, or (staff) any agent's by email. */
export async function plan(actor: AuthUser, agentEmail?: string) {
  const self = lc(actor.email);
  const target = agentEmail ? lc(agentEmail) : self;
  const isSelf = target === self;
  if (!isSelf && !isStaff(actor)) throw forbidden("Only staff can open another agent's plan.");
  const person = isSelf ? await personByEmail(self) : await personByEmail(target);
  if (!person) throw notFound("Can't open that plan.");
  const onRoster = person.role === "agent" || person.role === "broker" || person.role === "admin";
  const [row, auto, mail, help] = await Promise.all([
    loadRow(target),
    autoFor(target),
    getSetting<string>(mailKey(target), "on"),
    helpers(),
  ]);
  const start = planStart(row?.startedAt.getTime() ?? null, person.createdAt.getTime());
  return {
    name: person.name || actor.name,
    email: target,
    isSelf,
    isAgent: onRoster,
    canEdit: isSelf,
    // Help mode: staff checking boxes for an agent they opened.
    canHelp: !isSelf && isStaff(actor) && onRoster,
    helperName: actor.name,
    helpContact: help[0] ? first(help[0].name) : "The office",
    helped: (row?.data.helped ?? []).map(h => ({ id: h.id, byName: h.byName })),
    helpOpen: (row?.data.help ?? []).filter(h => h.status === "open").map(h => h.itemId),
    stored: row?.data.done ?? [],
    level: row?.data.level ?? 1,
    start,
    auto,
    mailOn: mail !== "off",
    // Worked out here for Kohda (Hub chat and Slack), which can't run the plan math; the page works it out itself.
    summary: planSummary(computePlan(row?.data.done ?? [], auto, start)),
  };
}

/** The plan in words: where they are, this week's tasks, the next one and what's still open from earlier weeks. */
function planSummary(p: ReturnType<typeof computePlan>) {
  const task = (i: (typeof p.thisWeek.items)[number]) => ({
    id: i.id,
    text: i.text,
    done: i.done,
    ...(i.byHub ? { checkedByHub: true } : {}),
    ...(i.autoNote ? { progress: i.autoNote } : {}),
    ...(i.button ? { button: i.button } : {}),
    ...(i.script ? { script: i.script.title } : {}),
  });
  return {
    day: p.day,
    week: p.week,
    weekTitle: p.thisWeek.title,
    tasksDone: p.tasksDone,
    total: p.total,
    active: p.active,
    thisWeek: p.thisWeek.items.filter(i => !i.milestone).map(task),
    milestone: p.thisWeek.items.find(i => i.milestone)?.text ?? null,
    next: p.next ? { id: p.next.id, text: p.next.text, week: p.next.week, ...(p.next.button ? { button: p.next.button } : {}) } : null,
    earlierOpen: p.earlierOpen.slice(0, 10).map(t => ({ id: t.id, text: t.text, week: t.week })),
  };
}

/** The agent's own checkbox. Only `itemId` moves; any "done by" mark on another task is kept. */
export async function toggle(actor: AuthUser, itemId: string, done: boolean) {
  if (!GROWTH_ITEM_IDS.includes(itemId)) throw badRequest("Unknown item.");
  const email = lc(actor.email);
  const [row, person] = await Promise.all([loadRow(email), personByEmail(email)]);
  const d: GrowthData = { done: [], level: 1, ...row?.data };
  const next = applyCheck(d.done, d.helped, itemId, done, null);
  await writeRow(email, actor.name, { ...d, done: next.done, helped: next.helped }, row, person?.createdAt ?? null);
}

/** Help mode: staff check or uncheck one task on an agent's plan ("Done by <staff>"). */
export async function helpToggle(actor: AuthUser, agentEmail: string, itemId: string, done: boolean) {
  if (!isStaff(actor)) throw forbidden("Only staff can do this.");
  if (!GROWTH_ITEM_IDS.includes(itemId)) throw badRequest("Unknown item.");
  const email = lc(agentEmail);
  if (email === lc(actor.email)) throw badRequest("Check your own tasks with the normal checkboxes.");
  const person = await personByEmail(email);
  if (!person) throw notFound("That agent isn't on the Hub.");
  const row = await loadRow(email);
  const now = Date.now();
  const helper = { by: lc(actor.email), byName: first(actor.name), at: now };
  const d: GrowthData = { done: [], level: 1, ...row?.data };
  const next = applyCheck(d.done, d.helped, itemId, done, helper);
  // A task done for them closes any open help request for it.
  const help = (d.help ?? []).map(h =>
    done && h.status === "open" && h.itemId === itemId ? { ...h, status: "done" as const, doneAt: now, doneBy: helper.by, doneByName: helper.byName } : h,
  );
  await writeRow(email, person.name, { ...d, done: next.done, helped: next.helped, help }, row, person.createdAt);
}

/** Agent taps "Help me with this" on a task, or "help with this week" (itemId "week-N") from the Monday email. */
export async function requestHelp(actor: AuthUser, itemId: string) {
  const email = lc(actor.email);
  const person = await personByEmail(email);
  if (!person || !["agent", "broker", "admin"].includes(person.role)) throw forbidden("Help requests are for SpaceMatch agents.");
  const text = itemText(itemId);
  if (!text) throw badRequest("Unknown task.");
  const row = await loadRow(email);
  const d: GrowthData = { done: [], level: 1, ...row?.data };
  if ((d.help ?? []).some(h => h.status === "open" && h.itemId === itemId)) return { already: true };
  const req: GrowthHelpRequest = { id: randomUUID(), itemId, itemText: text.slice(0, 400), status: "open", createdAt: Date.now() };
  await writeRow(email, person.name, { ...d, help: [...(d.help ?? []), req].slice(-60) }, row, person.createdAt);
  await helpNotify(person, req).catch(e => logger.warn("growth help notify failed", { err: String(e) }));
  return { already: false };
}

export async function cancelHelp(actor: AuthUser, itemId: string) {
  const email = lc(actor.email);
  const row = await loadRow(email);
  if (!row) return;
  const help = (row.data.help ?? []).filter(h => !(h.status === "open" && h.itemId === itemId));
  await writeRow(email, row.name, { ...row.data, help }, row, null);
}

async function helpNotify(person: Person, h: GrowthHelpRequest) {
  const path = `/growth?agent=${encodeURIComponent(person.email)}`;
  const href = hubLink(path);
  const body = `
      <p style="font-size:16px;color:#1c1a17;margin:0 0 10px"><b>${esc(person.name)}</b> asked for help with their 90-day plan:</p>
      <p style="font-size:16px;color:#1c1a17;margin:0 0 14px;padding:12px 14px;background:#fff;border-radius:10px">${esc(h.itemText)}</p>
      ${person.phone ? `<p style="font-size:16px;color:#1c1a17;margin:0 0 10px">Call or text: <b>${esc(person.phone)}</b></p>` : ""}
      <p style="font-size:15px;color:#3d3a35;margin:0">Open their plan to check the task off for them, or print their week for a call.</p>`;
  const to = await helpers();
  // All at once, not one after another: the agent's "Help me with this" waits on this.
  await Promise.all([
    ...to.map(t =>
      sendMail({
        to: t.email,
        subject: `${person.name} asked for help: 90-day plan`,
        text: `${person.name} asked for help with their 90-day plan: ${h.itemText}\n${href}`,
        html: shell("90-day plan help", body, { href, label: `Open ${first(person.name)}'s plan` }),
        tag: "growth.help",
      }).catch(e => logger.warn("growth help mail failed", { err: String(e), to: t.email })),
    ),
    notify(to.map(t => t.email), "team", { title: `${person.name} asked for help`, body: h.itemText.slice(0, 120), url: path }).catch(e =>
      logger.warn("growth help push failed", { err: String(e) }),
    ),
  ]);
}

/** Staff list: open requests first (oldest first), then the last 2 weeks of finished ones. */
export async function helpList(actor: AuthUser) {
  if (!isStaff(actor)) throw forbidden("Staff access required.");
  const rows = (await getOrm().select().from(learningProgress).where(eq(learningProgress.program, "growth"))) as GrowthRow[];
  const people = new Map((await roster()).map(p => [p.email, p]));
  const since = Date.now() - 14 * 864e5;
  const all = rows.flatMap(r =>
    (r.data.help ?? []).map(h => ({
      id: h.id,
      agentEmail: r.email,
      agentName: people.get(r.email)?.name ?? r.name,
      phone: people.get(r.email)?.phone ?? null,
      itemId: h.itemId,
      itemText: h.itemText,
      status: h.status,
      createdAt: h.createdAt,
      doneAt: h.doneAt ?? null,
      doneByName: h.doneByName ?? null,
    })),
  );
  return {
    open: all.filter(h => h.status === "open").sort((a, b) => a.createdAt - b.createdAt),
    done: all.filter(h => h.status === "done" && (h.doneAt ?? 0) > since).sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0)).slice(0, 20),
  };
}

export async function helpDone(actor: AuthUser, agentEmail: string, id: string) {
  if (!isStaff(actor)) throw forbidden("Staff access required.");
  const email = lc(agentEmail);
  const row = await loadRow(email);
  if (!row) throw notFound("Request not found.");
  const help = (row.data.help ?? []).map(h =>
    h.id === id && h.status === "open" ? { ...h, status: "done" as const, doneAt: Date.now(), doneBy: lc(actor.email), doneByName: first(actor.name) } : h,
  );
  await writeRow(email, row.name, { ...row.data, help }, row, null);
}

/** Monday email on/off (the agent's own setting). */
export async function setMail(actor: AuthUser, on: boolean) {
  await setSetting(mailKey(lc(actor.email)), on ? "on" : "off", lc(actor.email));
}

// ---------- staff views ----------

/** Every agent with tasks done per level, day/week and last activity (agents with no progress included). */
export async function team(actor: AuthUser) {
  if (!isStaff(actor)) throw forbidden("Staff access required.");
  const [people, rows] = await Promise.all([
    roster(),
    getOrm().select().from(learningProgress).where(eq(learningProgress.program, "growth")) as Promise<GrowthRow[]>,
  ]);
  const byEmail = new Map(rows.map(r => [r.email, r]));
  const now = Date.now();
  const list = await Promise.all(people.map(async p => {
    const r = byEmail.get(p.email);
    const pl = computePlan(r?.data.done ?? [], await autoFor(p.email), planStart(r?.startedAt.getTime() ?? null, p.createdAt.getTime()), now);
    const done = new Set(pl.weeks.flatMap(w => w.items.filter(i => i.done && !i.milestone).map(i => i.id)));
    return {
      name: p.name,
      email: p.email,
      done: pl.tasksDone,
      total: pl.total,
      day: pl.day,
      week: pl.week,
      levels: GROWTH_LEVELS.map(l => {
        const ids = l.weeks.flatMap(w => w.items.filter(i => !i.milestone).map(i => i.id));
        return { title: l.title, done: ids.filter(i => done.has(i)).length, total: ids.length };
      }),
      startedAt: r?.startedAt ?? null,
      updatedAt: r?.updatedAt ?? null,
    };
  }));
  return list.sort((a, b) => b.done - a.done || (b.updatedAt?.getTime() ?? 0) - (a.updatedAt?.getTime() ?? 0) || a.name.localeCompare(b.name));
}

// ---------- Monday email ----------

const bold = (s: string) => esc(s).replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>");

/**
 * Monday ~9:15am Chicago: each agent in their first 90 days with tasks left gets this week's tasks.
 * Runs only when GROWTH_PLAN_EMAILS=on. `only` = one agent (ignores the off switch and the 90-day window),
 * `to` = send there instead (staff test).
 */
export async function weeklyMail(opts: { only?: string; to?: string } = {}) {
  if (!opts.only && !config.growth.planEmails) return { skipped: "GROWTH_PLAN_EMAILS is off" };
  const people = (await roster()).filter(p => !opts.only || p.email === lc(opts.only));
  const rows = new Map(((await getOrm().select().from(learningProgress).where(eq(learningProgress.program, "growth"))) as GrowthRow[]).map(r => [r.email, r]));
  const base = config.appUrl.replace(/\/+$/, "");
  const sent: string[] = [];
  for (const p of people) {
    if (!opts.only && (await getSetting<string>(mailKey(p.email), "on")) === "off") continue;
    const r = rows.get(p.email);
    const pl = computePlan(r?.data.done ?? [], await autoFor(p.email), planStart(r?.startedAt.getTime() ?? null, p.createdAt.getTime()));
    if (!pl.active && !opts.only) continue;
    const todo = pl.thisWeek.items.filter(i => !i.milestone && !i.done);
    const items = todo.length
      ? todo.map(t => {
          const href = t.button?.to.startsWith("/") ? `${base}${t.button.to}` : t.button?.to.startsWith("http") ? t.button.to : null;
          return `<li style="margin:0 0 12px;font-size:16px;line-height:1.45;color:#1c1a17">${bold(t.text)}${href ? `<br><a href="${href}" style="color:#7a5a26;font-weight:600">${esc(t.button!.label)} →</a>` : ""}</li>`;
        }).join("")
      : `<li style="font-size:16px">This week's tasks are done. Nice work.</li>`;
    const earlier = pl.earlierOpen.length;
    const body = `
        <p style="font-size:16px;color:#1c1a17;margin:0 0 6px">Hi ${esc(first(p.name))}, you're on <b>day ${pl.day} of 90</b>: ${esc(pl.thisWeek.title)}.</p>
        <p style="font-size:15px;color:#3d3a35;margin:0 0 14px">${pl.tasksDone} of ${pl.total} tasks done${earlier ? ` · ${earlier} still open from earlier weeks` : ""}.</p>
        <ol style="padding-left:20px;margin:0 0 14px">${items}</ol>
        <p style="font-size:15px;color:#3d3a35;margin:0 0 8px"><b>Every day:</b> answer every new lead within the hour, have 5 real conversations, log them in Lofty.</p>
        <p style="font-size:15px;color:#3d3a35;margin:0 0 8px">Rather do it with someone? <a href="${base}/growth?help=week-${pl.week}" style="color:#7a5a26;font-weight:600">Ask for help with this week →</a> The office will reach out and can do it with you.</p>
        <p style="font-size:13px;color:#57534e;margin:14px 0 0">Don't want these? Turn off the Monday email at the bottom of your 90-day plan page.</p>`;
    const dest = opts.to ?? p.email;
    const subject = `Your 90-day plan · Week ${pl.week}: ${todo.length} task${todo.length === 1 ? "" : "s"} this week`;
    const res = await sendMail({
      to: dest,
      subject,
      text: `${subject}\n${base}/growth`,
      html: shell(`Your 90-day plan · Day ${pl.day}`, body, { href: `${base}/growth`, label: "Open my plan" }),
      tag: "growth.plan-weekly",
    }).catch(e => ({ status: "failed" as const, error: String(e) }));
    if (res.status !== "failed") sent.push(dest);
  }
  return { sent };
}

/** Staff: send one agent's Monday email to yourself, to see what they'd get. */
export async function mailTest(actor: AuthUser, agentEmail?: string) {
  if (!isStaff(actor) && agentEmail && lc(agentEmail) !== lc(actor.email)) throw forbidden("Staff access required.");
  return weeklyMail({ only: agentEmail ?? actor.email, to: lc(actor.email) });
}
