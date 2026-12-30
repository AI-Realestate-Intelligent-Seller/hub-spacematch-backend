import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { and, count, desc, eq, isNull, or } from "drizzle-orm";
import { Router } from "express";
import { z } from "zod";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { requireAuth } from "../../middlewares/auth.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, forbidden, notFound, serviceUnavailable } from "../../utils/http-error.js";
import { enqueue } from "../jobs/job.service.js";
import { listingInfoById, manageableListing } from "../listings/listing.service.js";
import { findActiveUser, listAssignableAgents } from "../users/user.service.js";
import { FORMS, type FormDef, formById, formTitleOf } from "./form-catalog.js";
import { buyBoxes, validateBuyBox } from "./cash-buyer.js";
import { pushFormReceived } from "./form.mail.js";
import { formPrefills, formSubmissions as submissions, type FormSubmission } from "./form.model.js";
import { sendMail } from "../../integrations/email/mailer.js";
import { openHouses } from "../open-houses/open-house.model.js";
import { newCheckCode, openHouseBySigninKey } from "../open-houses/open-house.service.js";
import { inboxRow as loftyInboxRow, inboxRows as loftyInboxRows, LOFTY_INBOX_PREFIX } from "../new-leads/new-leads.service.js";
import { can } from "../../shared/permissions.js";

const id = z.string().min(1).max(120);
const token = z.string().min(1).max(1000);
const key = z.object({ formId: id, listingId: id.optional(), agentId: id.optional(), prefillId: id.optional() });
const shareInput = z.object({
  listingId: id.optional(),
  // "me": the person making the link (the assistant doesn't know user ids).
  agentId: id.optional(),
  // Answers filled in ahead of time (client forms): the client sees them in place and completes the rest.
  answers: z.record(z.string().max(80), z.string().trim().max(4000)).optional(),
});
const submission = z.object({
  submissionId: z.uuid(),
  link: token.optional(),
  agent: id.optional(),
  answers: z.record(z.string().max(80), z.string().max(4000)),
  website: z.string().max(500).optional(),
  oh: z.string().max(64).optional(), // open house sign-in key (the host's QR or kiosk link)
  via: z.enum(["qr", "kiosk"]).optional(),
});
const update = z.object({ status: z.enum(["new", "contacted", "done"]), notes: z.string().trim().max(2000).optional() });
const isStaff = (actor: AuthUser) => can(actor, "forms.team");
const slug = (name: string) => name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");

function sign(data: string) {
  if (!config.auth.secret) throw serviceUnavailable("Form sharing is unavailable.");
  return createHmac("sha256", config.auth.secret).update("hub-form-link:v1:").update(data).digest("base64url");
}

function claim(formId: string, link: string) {
  const [data, signature, extra] = link.split(".");
  if (!data || !signature || extra !== undefined) throw notFound("This form link is invalid.");
  const expected = Buffer.from(sign(data));
  const actual = Buffer.from(signature);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw notFound("This form link is invalid.");
  const parsed = key.safeParse(JSON.parse(Buffer.from(data, "base64url").toString("utf8")));
  if (!parsed.success || parsed.data.formId !== formId) throw notFound("This form link is invalid.");
  return parsed.data;
}

/** Pre-filled answers: only this form's fields, with valid values; blanks dropped. Required fields are the client's to finish. */
function prefillOf(def: FormDef, raw: Record<string, string>, hasListing: boolean) {
  const out: Record<string, string> = {};
  for (const [fieldId, value] of Object.entries(raw)) {
    const field = def.fields.find(f => f.id === fieldId);
    if (!field) throw badRequest(`“${fieldId}” isn't a field of ${def.title}.`);
    if (!value || (fieldId === "propertyAddress" && hasListing)) continue;
    if (field.type === "email" && !z.email().safeParse(value).success) throw badRequest(`Enter a valid email for “${field.label}”.`);
    if (field.options && (field.type === "checks" ? value.split(", ") : [value]).some(option => !field.options?.includes(option))) {
      throw badRequest(`Choose one of the options for “${field.label}”: ${field.options.join(", ")}.`);
    }
    out[fieldId] = value;
  }
  return out;
}

type Agent = Awaited<ReturnType<typeof listAssignableAgents>>[number];

function cashSlug(agent: Agent, agents: Agent[]) {
  const base = slug(agent.name);
  return base && agents.filter(a => slug(a.name) === base).length === 1 ? base : `${base || "agent"}~${agent.id}`;
}

async function cashAgent(value: string) {
  const agents = await listAssignableAgents();
  const [base, suffix, extra] = value.split("~");
  const candidates = agents.filter(a => (slug(a.name) || "agent") === base);
  const match = extra !== undefined ? undefined : suffix
    ? candidates.find(a => a.id === suffix)
    : candidates.length === 1 && slug(candidates[0]!.name) ? candidates[0] : undefined;
  if (!match) throw notFound("This cash buyer link is unavailable. Please ask your agent for a new link.");
  return match;
}

async function destination(formId: string, link?: string, agentSlug?: string) {
  if (formId === "cash-buyer" && !link) return { listing: undefined, agent: await cashAgent(agentSlug ?? "") };
  const data = link ? claim(formId, link) : undefined;
  const listing = data?.listingId ? await listingInfoById(data.listingId) : undefined;
  if (data?.listingId && !listing) throw notFound("This listing is no longer available.");
  const agent = listing
    ? { name: listing.agentName, email: listing.agentEmail }
    : data?.agentId
      ? await findActiveUser(data.agentId)
      : !data && agentSlug ? (await listAssignableAgents()).find(a => slug(a.name) === agentSlug.toLowerCase()) : undefined;
  if (data?.agentId && !agent) throw notFound("This form link is no longer available.");
  return { listing, agent };
}

function rowView(row: FormSubmission) {
  const { id, createdAt, ...fields } = row;
  return { ...fields, _id: id, _creationTime: createdAt.getTime(), formTitle: formTitleOf(row.formId) };
}

function visible(actor: AuthUser, mine = false) {
  const owned = eq(submissions.agentEmail, actor.email.toLowerCase());
  if (mine || !isStaff(actor)) return owned;
  return can(actor, "forms.all") ? undefined : or(owned, isNull(submissions.agentEmail), or(eq(submissions.audience, "team"), eq(submissions.audience, "agent")));
}

export const formRoutes = Router();

/** The open house behind a sign-in key, with its listing and who the guests go to (the host, else whoever added it). */
async function signinEvent(key: string | undefined) {
  const event = key ? await openHouseBySigninKey(key) : undefined;
  if (!event) return undefined;
  const listing = event.listingId ? await listingInfoById(event.listingId) : undefined;
  const email = event.hostEmail ?? event.createdByEmail;
  const agent = (await listAssignableAgents()).find(a => a.email.toLowerCase() === email);
  return { event, listing, agent: agent ? { name: agent.name, email: agent.email } : undefined };
}

formRoutes.get("/:formId/context", async (req, res) => {
  const formId = id.parse(req.params.formId);
  if (!formById(formId)) throw notFound("This form no longer exists.");
  if (formId === "cash-buyer" && !req.query.link) {
    const agent = await cashAgent(id.parse(req.query.agent));
    res.setHeader("Cache-Control", "no-store");
    res.json({ agentName: agent.name, rosterEmail: agent.role === "ops" ? undefined : agent.email, buyBoxes });
    return;
  }
  if (formId === "open-house-signin" && typeof req.query.oh === "string") {
    const found = await signinEvent(req.query.oh);
    if (!found) throw notFound("This sign-in link has ended. Please ask your host for the current one.");
    res.setHeader("Cache-Control", "no-store");
    const { event, agent } = found;
    res.json({ address: event.address, agentName: agent?.name ?? event.hostName ?? null, answers: {}, openHouse: { date: event.date, start: event.start, end: event.end } });
    return;
  }
  const { listing, agent } = await destination(formId, token.parse(req.query.link));
  const prefillId = req.query.link ? claim(formId, token.parse(req.query.link)).prefillId : undefined;
  const [prefill] = prefillId
    ? await getOrm().select({ answers: formPrefills.answers }).from(formPrefills).where(and(eq(formPrefills.id, prefillId), eq(formPrefills.formId, formId)))
    : [];
  res.setHeader("Cache-Control", "no-store");
  res.json({ address: listing?.address ?? null, agentName: agent?.name ?? null, answers: prefill?.answers ?? {} });
});

formRoutes.post("/:formId/submissions", async (req, res) => {
  const formId = id.parse(req.params.formId);
  const def = formById(formId);
  if (!def) throw notFound("This form no longer exists.");
  const input = submission.parse(req.body);
  if (input.website?.trim()) { res.json({ ok: true }); return; }
  const routed = await destination(formId, input.link, def.audience === "client" ? input.agent : undefined);
  // Open house sign-in tied to one event: its address and listing, the host gets the lead, the guest gets a check code.
  const signin = def.id === "open-house-signin" ? await signinEvent(input.oh) : undefined;
  if (input.oh !== undefined && !signin) throw notFound("This sign-in link has ended.");
  const { listing, agent } = signin ?? routed;
  if ((signin || formId === "cash-buyer") && !agent) throw badRequest("An active recipient is required.");
  if (signin) input.answers.propertyAddress = signin.event.address;
  const answers: Record<string, string> = {};
  for (const field of def.fields) {
    const value = (field.id === "propertyAddress" && listing ? listing.address : input.answers[field.id] ?? "").trim();
    if (!value && field.required) throw badRequest(`Please fill in “${field.label}”.`);
    if (!value) continue;
    if (field.type === "email" && !z.email().safeParse(value).success) throw badRequest(`Enter a valid email for “${field.label}”.`);
    if (field.type === "tel" && value.replace(/\D/g, "").length < 10) throw badRequest(`Add the full number with area code (10 digits) for “${field.label}”.`);
    if (field.options && (field.type === "checks" ? value.split(", ") : [value]).some(option => !field.options?.includes(option))) {
      throw badRequest(`Choose a valid option for “${field.label}”.`);
    }
    answers[field.id] = value;
  }
  if (def.audience === "client" && !answers.email && !answers.phone) throw badRequest("Please add an email or a phone number.");
  if (formId === "cash-buyer") validateBuyBox(answers);
  const handoff = def.id === "lead-handoff" && answers.toAgent
    ? (await listAssignableAgents()).find(a => a.name === answers.toAgent)
    : undefined;
  const recipient = handoff ?? agent;
  const { savedId, code } = await getOrm().transaction(async db => {
    let checkCode: string | undefined;
    if (signin) {
      // Serialize allocation per event. A retry returns its original pass even at capacity.
      const [event] = await db.select().from(openHouses).where(eq(openHouses.id, signin.event.id)).for("update");
      if (!event || event.signinKey !== input.oh) throw notFound("This sign-in link has ended.");
      if ((event.hostEmail ?? event.createdByEmail) !== agent?.email.toLowerCase()) throw badRequest("The host changed. Please reload.");
      const guests = await db.select({ id: submissions.id, code: submissions.checkCode }).from(submissions)
        .where(eq(submissions.openHouseId, event.id));
      const prior = guests.find(g => g.id === input.submissionId);
      if (prior) return { savedId: undefined, code: prior.code };
      checkCode = newCheckCode(new Set(guests.map(g => g.code)));
    }
    const [saved] = await db.insert(submissions).values({
      id: input.submissionId,
      formId,
      listingId: listing?.id,
      agentEmail: recipient?.email.toLowerCase(),
      agentName: recipient?.name ?? answers.agentName,
      audience: def.audience,
      contactName: answers.fullName ?? answers.leadName ?? answers.agentName ?? "Form respondent",
      contactEmail: answers.email ?? answers.leadEmail,
      contactPhone: answers.phone ?? answers.leadPhone,
      propertyAddress: listing?.address ?? answers.propertyAddress,
      answers,
      isLead: def.lead ?? false,
      ...(signin ? { openHouseId: signin.event.id, signinVia: input.via ?? "qr", checkCode } : {}),
    }).onConflictDoNothing().returning({ id: submissions.id });
    if (saved) await enqueue("forms.received", { submissionId: saved.id }, new Date(), db);
    // New-lead forms: nobody marked it contacted within an hour → escalate (forms.escalate).
    if (saved && def.lead) await enqueue("forms.escalate", { submissionId: saved.id }, new Date(Date.now() + 60 * 60000), db);
    if (!saved && signin) throw badRequest("Please reload the form and try again.");
    return { savedId: saved?.id, code: checkCode };
  });
  if (savedId) await pushFormReceived(savedId);
  const contactName = answers.fullName ?? answers.leadName ?? answers.agentName ?? "";
  res.json({ ok: true, ...(signin ? { code, firstName: contactName.split(" ")[0] || null, address: listing?.address ?? answers.propertyAddress ?? signin.event.address } : {}) });
});

formRoutes.use(requireAuth);
formRoutes.get("/cash-pages", async (req, res) => {
  const actor = req.user!;
  const agents = await listAssignableAgents();
  const items = agents.filter(a => a.id === actor.id || isStaff(actor)).map(a => ({
    name: a.name, mine: a.id === actor.id, path: "/cash/" + encodeURIComponent(cashSlug(a, agents)),
  })).map(i => ({ ...i, url: `${config.appUrl.replace(/\/+$/, "")}${i.path}` }));
  res.json({ items, staff: isStaff(actor) });
});
formRoutes.get("/agents", async (_req, res) => {
  res.json({ items: (await listAssignableAgents()).map(({ id, name }) => ({ id, name })) });
});
// The form list for the assistant (the app renders from its own copy): which forms exist, and one form's fields.
const fieldView = (f: FormDef["fields"][number]) => ({ id: f.id, label: f.label, type: f.type, required: f.required ?? false, ...(f.options ? { options: f.options } : {}) });
formRoutes.get("/catalog", (_req, res) => {
  res.json({ items: FORMS.map(f => ({ id: f.id, group: f.group, title: f.title, blurb: f.blurb, audience: f.audience, needsListing: f.id === "open-house-signin", askedAddress: f.fields.some(x => x.id === "propertyAddress") })) });
});
formRoutes.get("/catalog/:formId", (req, res) => {
  const def = formById(id.parse(req.params.formId));
  if (!def) throw notFound("No such form.");
  res.json({ id: def.id, group: def.group, title: def.title, blurb: def.blurb, audience: def.audience, fields: def.fields.map(fieldView) });
});

/** A signed link to a form (optionally for a listing or an agent, and with answers filled in ahead of time). */
async function makeLink(actor: AuthUser, formId: string, input: z.infer<typeof shareInput>) {
  const def = formById(formId);
  if (!def) throw notFound("This form no longer exists.");
  const { listingId, answers } = input;
  const agentId = input.agentId === "me" ? actor.id : input.agentId ?? (formId === "cash-buyer" ? actor.id : undefined);
  if (formId === "cash-buyer") {
    if (listingId) throw badRequest("Choose an agent for this form.");
    const agents = await listAssignableAgents();
    const recipient = agents.find(a => a.id === (agentId ?? actor.id));
    if (!recipient) throw badRequest("Choose an active agent.");
    if (!answers || !Object.keys(answers).length) {
      const path = "/cash/" + encodeURIComponent(cashSlug(recipient, agents));
      return { def, link: path, url: config.appUrl + path, prefilled: [] };
    }
  }
  if (formId === "open-house-signin" && !listingId) throw badRequest("Choose the listing for this open house.");
  if (listingId) await manageableListing(actor, listingId);
  if (agentId) {
    const recipient = await findActiveUser(agentId);
    if (!recipient || recipient.role === "guest") throw badRequest("Choose an active agent.");
  }
  const prefill = answers ? prefillOf(def, answers, Boolean(listingId)) : {};
  let prefillId: string | undefined;
  if (Object.keys(prefill).length) {
    prefillId = randomBytes(12).toString("base64url");
    await getOrm().insert(formPrefills).values({ id: prefillId, formId, answers: prefill, createdBy: actor.id });
  }
  const data = Buffer.from(JSON.stringify({ formId, listingId, agentId: listingId || def.audience !== "client" ? undefined : agentId, prefillId })).toString("base64url");
  const link = `${data}.${sign(data)}`;
  return { def, link, url: `${config.appUrl}/f/${encodeURIComponent(formId)}?link=${encodeURIComponent(link)}`, prefilled: Object.keys(prefill) };
}

formRoutes.post("/:formId/share", async (req, res) => {
  const { link, url, prefilled } = await makeLink(req.user!, id.parse(req.params.formId), shareInput.parse(req.body));
  res.json({ link, url, prefilled });
});

// The Hub emails the client the form link (from "<agent> via SpaceMatch"; replies go to the agent).
const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const emailInput = shareInput.extend({
  to: z.email().max(200),
  name: z.string().trim().max(120).optional(),
  message: z.string().trim().max(1500).optional(),
});
formRoutes.post("/:formId/email", async (req, res) => {
  const actor = req.user!;
  const { to, name, message, ...share } = emailInput.parse(req.body);
  const { def, url, prefilled } = await makeLink(actor, id.parse(req.params.formId), share);
  const hello = name ? `Hi ${name.split(/\s+/)[0]},` : "Hi,";
  const note = message || `Here's a quick form from SpaceMatch: ${def.title}. It only takes a few minutes.`;
  const sent = await sendMail({
    to,
    subject: `${def.title} — from ${actor.name}`,
    fromName: `${actor.name} via SpaceMatch`,
    replyTo: actor.email,
    tag: `form-email:${def.id}`,
    text: `${hello}\n\n${note}\n\n${url}\n\n${actor.name}\nSpaceMatch`,
    html: `<p>${esc(hello)}</p><p>${esc(note).replace(/\n/g, "<br>")}</p>`
      + `<p><a href="${esc(url)}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#0A0A0A;color:#fff;text-decoration:none;font-weight:600">Open ${esc(def.title)}</a></p>`
      + `<p style="color:#666;font-size:13px">Or copy this link: ${esc(url)}</p><p>${esc(actor.name)}<br>SpaceMatch</p>`,
  });
  if (sent.status === "failed") throw serviceUnavailable("The email couldn't be sent right now. Try again, or share the link instead.");
  res.json({ sent: sent.status === "sent", logged: sent.status === "logged", to, url, prefilled });
});
formRoutes.get("/inbox", async (req, res) => {
  const actor = req.user!;
  const status = z.enum(["new", "contacted", "done", "all"]).optional().parse(req.query.status);
  const mine = req.query.scope === "mine";
  const scope = visible(actor, mine);
  const filter = status && status !== "all" ? and(scope, eq(submissions.status, status)) : scope;
  const db = getOrm();
  const [rows, grouped, lofty] = await Promise.all([
    db.select().from(submissions).where(filter).orderBy(desc(submissions.createdAt)).limit(300),
    status ? db.select({ status: submissions.status, n: count() }).from(submissions).where(scope).groupBy(submissions.status) : [],
    // Lofty leads (staff only; synced from Lofty every 5 minutes) sit next to form responses.
    loftyInboxRows(actor, mine),
  ]);
  const counts = { new: 0, contacted: 0, done: 0, all: 0 };
  for (const group of grouped) {
    counts[group.status] = group.n;
    counts.all += group.n;
  }
  for (const l of lofty) {
    counts[l.status]++;
    counts.all++;
  }
  const merged = [...rows.map(rowView), ...lofty.filter(l => !status || status === "all" || l.status === status)]
    .sort((a, b) => b._creationTime - a._creationTime);
  res.setHeader("Cache-Control", "no-store");
  res.json({ rows: merged, ...(status ? { counts } : {}), me: { isAdmin: isStaff(actor) && can(actor, "forms.all"), isOps: isStaff(actor) && !can(actor, "forms.all") } });
});
formRoutes.get("/inbox/:id", async (req, res) => {
  const rowId = id.parse(req.params.id);
  res.setHeader("Cache-Control", "no-store");
  if (rowId.startsWith(LOFTY_INBOX_PREFIX)) {
    const lead = await loftyInboxRow(req.user!, rowId);
    if (!lead) throw notFound();
    res.json(lead);
    return;
  }
  const [row] = await getOrm().select().from(submissions)
    .where(and(visible(req.user!), eq(submissions.id, rowId)));
  if (!row) throw notFound();
  res.json(rowView(row));
});
formRoutes.get("/counts", async (req, res) => {
  const actor = req.user!;
  const filter = and(visible(actor), eq(submissions.status, "new"));
  const [totals, leads] = await Promise.all([
    getOrm().select({ total: count() }).from(submissions).where(filter),
    getOrm().select().from(submissions).where(and(filter, eq(submissions.isLead, true))).orderBy(desc(submissions.createdAt)).limit(5),
  ]);
  res.setHeader("Cache-Control", "no-store");
  res.json({ newCount: totals[0]?.total ?? 0, newLeads: leads.map(rowView) });
});
formRoutes.patch("/inbox/:id", async (req, res) => {
  const [row] = await getOrm().update(submissions).set(update.parse(req.body)).where(and(visible(req.user!), eq(submissions.id, id.parse(req.params.id)))).returning();
  if (!row) throw notFound();
  res.json(rowView(row));
});
formRoutes.put("/inbox/:id/agent", async (req, res) => {
  const actor = req.user!;
  if (!isStaff(actor)) throw forbidden();
  const { agentId } = z.object({ agentId: id }).parse(req.body);
  const agent = await findActiveUser(agentId);
  if (!agent || agent.role === "guest") throw badRequest("Choose an active agent.");
  const [row] = await getOrm().update(submissions).set({ agentEmail: agent.email.toLowerCase(), agentName: agent.name })
    .where(and(visible(actor), eq(submissions.id, id.parse(req.params.id)))).returning();
  if (!row) throw notFound();
  await enqueue("forms.received", { submissionId: row.id });
  await pushFormReceived(row.id);
  res.json(rowView(row));
});
