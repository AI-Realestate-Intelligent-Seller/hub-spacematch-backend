// "Why SpaceMatch" link: each agent's branded pitch page for prospects on the phone (was convex/whyLinks.ts).
// Agents make a tracked link (prospect first name + sell/buy/both), send it, and watch it live. A one-time
// tutorial gates sending. Public page: /m/<agent-slug>?k=<token> (no token = the agent's everyday page).
import { randomInt, randomUUID } from "node:crypto";
import { and, desc, eq, gt, like } from "drizzle-orm";
import { z } from "zod";
import { getOrm } from "../../db/client.js";
import { signedDownloadUrl } from "../../integrations/storage/storage.client.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, forbidden, notFound } from "../../utils/http-error.js";
import { pushToEmail } from "../announcements/announcement.service.js";
import { formSubmissions } from "../forms/form.model.js";
import { enqueue } from "../jobs/job.service.js";
import { appSettings } from "../settings/setting.model.js";
import { getSetting, setSetting } from "../settings/setting.service.js";
import { users, type UserRow } from "../users/user.model.js";
import { quizForClient, WHY_QUIZ } from "./why.quiz.js";
import { type WhyLink, whyLinks } from "./why.model.js";
import { can } from "../../shared/permissions.js";

export const PATHS = ["sell", "buy", "both"] as const;
export const CHANNELS = ["text", "email", "copy", "qr", "present"] as const;
export type WhyPath = (typeof PATHS)[number];
export const WHY_FORM_ID = "why-spacematch";

const TUTORIAL = "whytutorial:";
const tutKey = (email: string) => `${TUTORIAL}${email.toLowerCase()}`;
type Tut = { at: string; name: string };
const ALPHA = "abcdefghjkmnpqrstuvwxyz23456789";
const newToken = () => Array.from({ length: 7 }, () => ALPHA[randomInt(ALPHA.length)]).join("");
const isStaff = (a: AuthUser) => can(a, "agents.act_for");
export const agentSlug = (name: string) => name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
const clean = (s: string | undefined, max = 200) => (s ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);

/** Agents who have a Why page: the active roster (agents and admins), like the public roster. */
async function roster(): Promise<UserRow[]> {
  const rows = await getOrm().select().from(users).where(eq(users.status, "active")).orderBy(users.name);
  return rows.filter(u => u.role === "agent" || u.role === "admin");
}

/** Whose page a signed-in user works with. Agents = themselves; staff may pick any agent. */
async function resolveAgent(actor: AuthUser, as?: string) {
  const team = await roster();
  const want = (as ?? actor.email).toLowerCase();
  if (want !== actor.email.toLowerCase() && !isStaff(actor)) throw forbidden("Staff access required.");
  const agent = team.find(u => u.email === want) ?? (isStaff(actor) && !as ? team[0] : undefined);
  if (!agent) throw notFound("You aren't on the agent roster yet, so you don't have a Why SpaceMatch page.");
  return { agent, team };
}

const linkView = (r: WhyLink) => ({
  token: r.token, prospectName: r.prospectName, path: r.path, chosenPath: r.chosenPath, channel: r.channel,
  createdAt: r.createdAt, opens: r.opens, firstOpenedAt: r.firstOpenedAt, lastSeenAt: r.lastSeenAt,
  section: r.section, sections: r.sections, actions: r.actions, requestedAt: r.requestedAt,
});

// ---------- signed-in (agents) ----------

/** Everything the /why screen and the Home tile need, in one call. */
export async function overview(actor: AuthUser, as?: string) {
  const { agent, team } = await resolveAgent(actor, as);
  const tut = await getSetting<Tut | null>(tutKey(actor.email), null);
  const links = tut
    ? await getOrm().select().from(whyLinks).where(eq(whyLinks.agentEmail, agent.email)).orderBy(desc(whyLinks.createdAt)).limit(25)
    : [];
  return {
    tutorial: { done: !!tut, at: tut?.at ?? null },
    quiz: tut ? [] : quizForClient(),
    isStaff: isStaff(actor),
    agents: isStaff(actor) ? team.map(u => ({ name: u.name, email: u.email })) : [],
    agent: { name: agent.name, email: agent.email, slug: agentSlug(agent.name) },
    links: links.map(linkView),
  };
}

export async function completeTutorial(actor: AuthUser, answers: number[]) {
  const wrong = WHY_QUIZ.filter((q, i) => answers[i] !== q.answer).map(q => q.q);
  if (wrong.length) return { ok: false, wrong };
  await setSetting(tutKey(actor.email), { at: new Date().toISOString(), name: actor.name } satisfies Tut, actor.email);
  return { ok: true, wrong: [] as string[] };
}

export async function createLink(actor: AuthUser, a: { as?: string; prospectName: string; path: WhyPath; channel: (typeof CHANNELS)[number] }) {
  if (!(await getSetting<Tut | null>(tutKey(actor.email), null))) throw badRequest("Finish the 3-minute tutorial first.");
  const { agent } = await resolveAgent(actor, a.as);
  const slug = agentSlug(agent.name);
  for (let i = 0; i < 5; i++) {
    const token = newToken();
    const [row] = await getOrm().insert(whyLinks).values({
      token, agentSlug: slug, agentEmail: agent.email, createdByEmail: actor.email.toLowerCase(),
      prospectName: clean(a.prospectName, 40), path: a.path, channel: a.channel,
    }).onConflictDoNothing().returning({ token: whyLinks.token });
    if (row) return { token: row.token, slug };
  }
  throw new Error("Couldn't make a unique link token.");
}

export async function setChannel(actor: AuthUser, token: string, channel: (typeof CHANNELS)[number]) {
  const [row] = await getOrm().select().from(whyLinks).where(eq(whyLinks.token, token));
  if (!row) throw notFound();
  if (row.agentEmail !== actor.email.toLowerCase() && row.createdByEmail !== actor.email.toLowerCase() && !isStaff(actor)) throw forbidden();
  await getOrm().update(whyLinks).set({ channel }).where(eq(whyLinks.token, token));
}

/** Staff: who finished the tutorial and how much each agent uses the link (last 30 days). */
export async function teamAdoption(actor: AuthUser) {
  if (!isStaff(actor)) throw forbidden("Staff access required.");
  const since = new Date(Date.now() - 30 * 864e5);
  const [team, tuts, links] = await Promise.all([
    roster(),
    getOrm().select().from(appSettings).where(like(appSettings.key, `${TUTORIAL}%`)),
    getOrm().select({ agentEmail: whyLinks.agentEmail, opens: whyLinks.opens, requestedAt: whyLinks.requestedAt })
      .from(whyLinks).where(gt(whyLinks.createdAt, since)),
  ]);
  const done = new Map(tuts.map(t => [t.key.slice(TUTORIAL.length), (t.value as Tut).at]));
  return team.map(u => {
    const mine = links.filter(l => l.agentEmail === u.email);
    return {
      name: u.name, tutorialAt: done.get(u.email) ?? null, sent: mine.length,
      opened: mine.filter(l => l.opens > 0).length, requests: mine.filter(l => l.requestedAt).length,
    };
  });
}

// ---------- public (prospect page) ----------

/** The agent behind /m/<slug>, from the live roster, and the prospect's link when ?k= is valid. */
export async function publicPage(slug: string, token?: string) {
  const agent = (await roster()).find(u => agentSlug(u.name) === slug.toLowerCase());
  if (!agent) throw notFound("This link isn't valid anymore.");
  const [link] = token ? await getOrm().select().from(whyLinks).where(and(eq(whyLinks.token, clean(token, 12)), eq(whyLinks.agentEmail, agent.email))) : [];
  return {
    agent: {
      name: agent.name, email: agent.email, phone: agent.phone ?? "", title: agent.title, lic: agent.licenseNo, bio: agent.bio,
      photo: agent.photoKey ? await signedDownloadUrl(agent.photoKey, 24 * 3600).catch(() => null) : null,
    },
    link: link ? { prospectName: link.prospectName, path: link.path } : null,
  };
}

export async function ping(a: { token: string; open?: boolean; section?: string; action?: string; path?: WhyPath }) {
  const [row] = await getOrm().select().from(whyLinks).where(eq(whyLinks.token, clean(a.token, 12)));
  if (!row) return;
  const now = new Date();
  const patch: Partial<WhyLink> = { lastSeenAt: now };
  if (a.open) {
    patch.opens = row.opens + 1;
    if (!row.firstOpenedAt) {
      patch.firstOpenedAt = now;
      await pushToEmail(row.agentEmail, {
        title: `${row.prospectName || "Your prospect"} just opened your link`,
        body: "They're on your Why SpaceMatch page right now. Open the Hub to see what they're looking at.",
        url: "/why",
      }, "leads").catch(() => null);
    }
  }
  const section = clean(a.section, 40);
  if (section) {
    patch.section = section;
    if (!row.sections.includes(section) && row.sections.length < 30) patch.sections = [...row.sections, section];
  }
  const action = clean(a.action, 60);
  if (action && !row.actions.includes(action) && row.actions.length < 40) patch.actions = [...row.actions, action];
  if (a.path) patch.chosenPath = a.path;
  await getOrm().update(whyLinks).set(patch).where(eq(whyLinks.token, row.token));
}

export const requestInput = z.object({
  agentSlug: z.string().max(120), token: z.string().max(40).optional(), path: z.enum(PATHS).catch("sell"),
  fullName: z.string().max(200), phone: z.string().max(60), email: z.string().max(200), address: z.string().max(400),
  timeline: z.string().max(80), note: z.string().max(2000), hp: z.string().max(500),
});

/** Prospect asks for the next step → a lead in the agent's Hub inbox, an email and a push. */
export async function request(a: z.infer<typeof requestInput>) {
  if (a.hp) return;
  const agent = (await roster()).find(u => agentSlug(u.name) === a.agentSlug.toLowerCase());
  if (!agent) throw notFound("This link isn't valid anymore.");
  const fullName = clean(a.fullName, 80);
  const email = clean(a.email, 120).toLowerCase();
  const phone = clean(a.phone, 30);
  if (fullName.length < 2) throw badRequest("Please add your name.");
  if (!email && !phone) throw badRequest("Please add a phone number or an email.");
  if (email && !z.email().safeParse(email).success) throw badRequest("That email doesn't look right.");
  if (phone && phone.replace(/\D/g, "").length < 10) throw badRequest("That phone number doesn't look right.");
  const what = { sell: "Home value + selling plan", buy: "Home search plan", both: "Sell-and-buy plan" }[a.path];
  const answers: Record<string, string> = { Name: fullName };
  if (phone) answers.Phone = phone;
  if (email) answers.Email = email;
  answers["Asked for"] = what;
  const address = clean(a.address);
  if (address) answers[a.path === "buy" ? "Looking in" : "Property address"] = address;
  if (clean(a.timeline)) answers.Timeline = clean(a.timeline, 40);
  if (clean(a.note)) answers.Note = clean(a.note, 1000);
  const [link] = a.token ? await getOrm().select().from(whyLinks).where(and(eq(whyLinks.token, clean(a.token, 12)), eq(whyLinks.agentEmail, agent.email))) : [];
  if (link?.sections.length) answers["Viewed on the page"] = link.sections.join(", ");
  if (link?.actions.length) answers.Tapped = link.actions.join(", ");
  answers.Source = `Why SpaceMatch link (${agent.name})`;
  const id = randomUUID();
  await getOrm().transaction(async db => {
    await db.insert(formSubmissions).values({
      id, formId: WHY_FORM_ID, agentEmail: agent.email, agentName: agent.name, audience: "client",
      contactName: fullName, contactEmail: email || null, contactPhone: phone || null,
      propertyAddress: a.path === "buy" ? null : address || null, answers, isLead: true,
    });
    if (link) {
      await db.update(whyLinks).set({
        requestedAt: new Date(), lastSeenAt: new Date(),
        actions: link.actions.includes("Asked for a plan") ? link.actions : [...link.actions, "Asked for a plan"],
      }).where(eq(whyLinks.token, link.token));
    }
    await enqueue("forms.received", { submissionId: id }, new Date(), db);
  });
  await pushToEmail(agent.email, {
    title: `${fullName} asked for a ${what.toLowerCase()}`,
    body: [phone, email].filter(Boolean).join(" · ") || "Open the Hub inbox",
    url: `/inbox?open=${id}`,
  }, "leads").catch(() => null);
}
