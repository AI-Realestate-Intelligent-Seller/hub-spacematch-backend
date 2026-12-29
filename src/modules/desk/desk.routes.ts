import { randomBytes } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { Router } from "express";
import { z } from "zod";
import { getOrm } from "../../db/client.js";
import { requireAuth, requirePermission, requireRole } from "../../middlewares/auth.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, conflict, forbidden, notFound } from "../../utils/http-error.js";
import { newId } from "../../utils/id.js";
import { chicagoDaytime } from "../../shared/chicago.js";
import { enqueue } from "../jobs/job.service.js";
import { findActiveUserByEmail, listAssignableAgents } from "../users/user.service.js";
import { leadChanges } from "./desk.changes.js";
import { deskAgents, deskLeads, type FieldChange, type Hours, type LeadData, type Stage } from "./desk.model.js";
import { can } from "../../shared/permissions.js";

const DAY = 864e5;
const DEFAULT_HOURS: Hours = { sun: null, mon: [540, 1140], tue: [540, 1140], wed: [540, 1140], thu: [540, 1140], fri: [540, 1140], sat: [540, 1140] };
const DEFAULT_PROFILE = { languages: [], areas: "", specialties: [], active: true };
const OPEN = ["booked", "accepted"] as const;
const isOpen = (stage: Stage) => stage === "booked" || stage === "accepted";
const staff = (u: AuthUser) => can(u, "desk.manage");
const id = z.string().min(1).max(120);
const token = z.string().regex(/^(?:[a-z0-9]{24}|[a-f0-9]{32})$/);
const lead = z.object({
  source: z.string().trim().min(1).max(80), leadType: z.enum(["seller", "buyer", "both", "renter", "landlord"]),
  name: z.string().trim().min(1).max(120), phone: z.string().trim().max(40).optional(),
  email: z.union([z.email(), z.literal("")]).optional().transform(value => value?.toLowerCase()),
  language: z.string().trim().max(40).optional(), rating: z.string().max(30).optional(),
  notes: z.string().trim().max(3000).optional(), rawText: z.string().trim().max(3000).optional(),
  details: z.record(z.string().max(40), z.string().trim().max(600)),
});
const booking = z.object({
  agentEmail: z.email().transform(email => email.toLowerCase()), apptStart: z.number().int().positive().max(8640000000000000),
  apptMinutes: z.number().int().min(15).max(240), apptKind: z.enum(["listing", "phone", "video", "office", "showing"]),
  apptLocation: z.string().trim().max(300).optional(),
});
const response = z.object({ action: z.enum(["accept", "decline"]), reason: z.string().trim().max(300).optional() });
const outcome = z.object({ outcome: z.enum(["met", "signed", "rescheduled", "no_show", "not_fit"]), note: z.string().trim().max(1000).optional() });
const profile = z.object({
  hours: z.partialRecord(z.enum(["sun", "mon", "tue", "wed", "thu", "fri", "sat"]),
    z.tuple([z.number().int().min(0), z.number().int().max(1440)]).refine(([start, end]) => start < end).nullable()).optional(),
  languages: z.array(z.string().trim().max(50)).max(10).optional(), areas: z.string().trim().max(500).optional(),
  active: z.boolean().optional(),
});

type Row = typeof deskLeads.$inferSelect;
const present = (r: Row) => ({ ...r.data, id: r.id, stage: r.stage, agentEmail: r.agentEmail, createdAt: r.createdAt });
const log = (data: LeadData, by: string, text: string, changes?: FieldChange[]) =>
  [...data.history, { at: Date.now(), by, text, ...(changes ? { changes } : {}) }].slice(-60);
const profileView = (p?: { hours?: Hours; languages: string[]; areas: string; specialties: string[]; active: boolean }) =>
  ({ ...DEFAULT_PROFILE, ...p, hours: p?.hours ?? DEFAULT_HOURS, hoursSet: !!p?.hours });

async function saveProfile(email: string, a: z.infer<typeof profile>) {
  await getOrm().insert(deskAgents).values({ email, profile: { ...DEFAULT_PROFILE, ...a } })
    .onConflictDoUpdate({ target: deskAgents.email, set: { profile: sql`${deskAgents.profile} || ${JSON.stringify(a)}::jsonb` } });
}

type Actor = { user: AuthUser; staffOutcome?: boolean } | { token: string };
async function transition(ref: string, actor: Actor, change: z.infer<typeof response> | z.infer<typeof outcome>) {
  await getOrm().transaction(async tx => {
    const [row] = await tx.select().from(deskLeads).where("token" in actor ? eq(deskLeads.token, ref) : eq(deskLeads.id, ref)).for("update");
    if (!row?.data.bookedAt || ("user" in actor && row.agentEmail !== actor.user.email.toLowerCase()
      && !(staff(actor.user) && ("action" in change || actor.staffOutcome)))) throw notFound("Appointment not found.");
    const data = row.data;
    const by = "user" in actor ? actor.user.name : data.agentName ?? "Agent";
    const now = Date.now();
    let stage: Stage;
    let next: LeadData;
    let notice: string | undefined;
    if ("action" in change) {
      stage = change.action === "accept" ? "accepted" : "needs_agent";
      if (row.stage === stage) return;
      if (!isOpen(row.stage)) throw conflict("This appointment is no longer open.");
      const reason = change.reason || "No reason given";
      next = { ...data, respondedAt: now, declineReason: change.action === "decline" ? reason : undefined,
        history: log(data, by, change.action === "accept" ? "Accepted" : `Can't make it: ${reason}`) };
      if (change.action === "decline") notice = "declined";
    } else {
      if (data.outcome === change.outcome && !isOpen(row.stage)) return;
      if (!isOpen(row.stage) || !data.apptStart || now < data.apptStart + (data.apptMinutes ?? 60) * 60000) {
        throw conflict("Log the outcome after the appointment ends.");
      }
      stage = change.outcome === "rescheduled" ? "needs_agent" : "done";
      next = { ...data, outcome: change.outcome, outcomeNote: change.note, outcomeAt: now,
        history: log(data, by, `Outcome: ${change.outcome}`) };
      if (stage === "needs_agent") notice = "reschedule";
      if (change.outcome === "signed") notice = "signed";
    }
    await tx.update(deskLeads).set({ stage, data: next }).where(eq(deskLeads.id, row.id));
    if (notice) await enqueue("desk.notice", { id: row.id, kind: notice, token: row.token }, new Date(), tx);
  });
}

export const deskRoutes = Router();
export const publicDeskRoutes = Router();
for (const router of [deskRoutes, publicDeskRoutes]) {
  router.use((_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); });
}
deskRoutes.use(requireAuth);
deskRoutes.get("/appointments", async (req, res) => {
  const u = req.user!;
  const email = u.email.toLowerCase();
  const db = getOrm();
  const [rows, [p]] = await Promise.all([
    db.select().from(deskLeads).where(eq(deskLeads.agentEmail, email)),
    db.select().from(deskAgents).where(eq(deskAgents.email, email)),
  ]);
  res.json({ isAgent: u.role === "agent" || u.role === "admin", isDesk: staff(u), profile: profileView(p?.profile),
    rows: rows.filter(r => r.data.bookedAt && (isOpen(r.stage) || (r.data.outcomeAt ?? r.data.respondedAt ?? r.data.apptStart ?? 0) > Date.now() - 30 * DAY))
      .sort((a, b) => (a.data.apptStart ?? 0) - (b.data.apptStart ?? 0)).map(present) });
});
/** Home tile numbers: staff see the desk queue; agents see their pending appointments. */
deskRoutes.get("/home-counts", async (req, res) => {
  const u = req.user!;
  const isDesk = staff(u);
  const now = Date.now();
  const ended = (r: Row) => (r.data.apptStart ?? 0) + (r.data.apptMinutes ?? 60) * 60000 < now;
  const db = getOrm();
  const [mine, open, queue] = await Promise.all([
    db.select().from(deskLeads).where(and(eq(deskLeads.agentEmail, u.email.toLowerCase()), inArray(deskLeads.stage, [...OPEN]))),
    isDesk ? db.select().from(deskLeads).where(inArray(deskLeads.stage, [...OPEN])) : Promise.resolve([] as Row[]),
    isDesk ? db.select({ stage: deskLeads.stage, n: sql<number>`count(*)::int` }).from(deskLeads)
      .where(inArray(deskLeads.stage, ["to_vet", "needs_agent"])).groupBy(deskLeads.stage) : Promise.resolve([]),
  ]);
  const upcoming = mine.filter(r => (r.data.apptStart ?? 0) > now).sort((a, b) => (a.data.apptStart ?? 0) - (b.data.apptStart ?? 0));
  const count = (s: Stage) => queue.find(q => q.stage === s)?.n ?? 0;
  res.json({
    isDesk,
    pending: mine.filter(r => r.stage === "booked").length,
    outcomeDue: mine.filter(ended).length,
    next: upcoming[0] ? { name: upcoming[0].data.name, at: upcoming[0].data.apptStart ?? 0 } : null,
    desk: isDesk ? { toVet: count("to_vet"), rebook: count("needs_agent"), waiting: open.filter(r => r.stage === "booked").length, followup: open.filter(ended).length } : null,
  });
});
deskRoutes.put("/profile", requireRole("admin", "agent"), async (req, res) => {
  const { active: _active, ...a } = profile.parse(req.body);
  await saveProfile(req.user!.email.toLowerCase(), a);
  res.json({ ok: true });
});
deskRoutes.post("/appointments/:id/respond", async (req, res) => {
  await transition(id.parse(req.params.id), { user: req.user! }, response.parse(req.body));
  res.json({ ok: true });
});
deskRoutes.post("/appointments/:id/outcome", async (req, res) => {
  await transition(id.parse(req.params.id), { user: req.user! }, outcome.parse(req.body));
  res.json({ ok: true });
});
publicDeskRoutes.get("/:token", async (req, res) => {
  const [row] = await getOrm().select().from(deskLeads).where(eq(deskLeads.token, token.parse(req.params.token)));
  if (!row?.data.bookedAt || row.stage === "to_vet" || row.stage === "closed") throw notFound("This appointment link is no longer valid.");
  const { name, phone, email, leadType, source, language, rating, details, notes, agentName, apptStart, apptMinutes, apptKind, apptLocation, outcome, bookedByName } = row.data;
  res.json({ name, phone, email, leadType, source, language, rating, details, notes, agentName, apptStart, apptMinutes, apptKind, apptLocation, outcome, bookedByName, stage: row.stage });
});
publicDeskRoutes.post("/:token/respond", async (req, res) => {
  await transition(token.parse(req.params.token), { token: req.params.token }, response.parse(req.body));
  res.json({ ok: true });
});
publicDeskRoutes.post("/:token/outcome", async (req, res) => {
  await transition(token.parse(req.params.token), { token: req.params.token }, outcome.parse(req.body));
  res.json({ ok: true });
});

deskRoutes.use(requirePermission("desk.manage"));
deskRoutes.get("/board", async (req, res) => {
  const u = req.user!;
  const db = getOrm();
  const [rows, profiles, roster] = await Promise.all([
    db.select().from(deskLeads).orderBy(desc(deskLeads.createdAt)).limit(600),
    db.select().from(deskAgents), listAssignableAgents(),
  ]);
  const prefs = new Map(profiles.map(p => [p.email, p.profile]));
  const agents = roster.filter(a => a.role !== "ops").map(a => {
    const dates = rows.filter(r => r.agentEmail === a.email).flatMap(r => r.data.bookedAt ?? []);
    return { ...a, ...profileView(prefs.get(a.email)), lastBookedAt: Math.max(0, ...dates), booked30: dates.filter(date => date > Date.now() - 30 * DAY).length };
  });
  res.json({ me: { email: u.email, name: u.name, isAdmin: can(u, "desk.delete") }, rows: rows.map(present), agents });
});
deskRoutes.put("/agents/:email", async (req, res) => {
  const email = z.email().parse(req.params.email).toLowerCase();
  const agent = await findActiveUserByEmail(email);
  if (!agent || (agent.role !== "agent" && agent.role !== "admin")) throw notFound("Agent not found.");
  await saveProfile(email, profile.parse(req.body));
  res.json({ ok: true });
});
deskRoutes.post("/leads", async (req, res) => {
  const u = req.user!;
  const a = lead.parse(req.body);
  const leadId = newId();
  await getOrm().insert(deskLeads).values({ id: leadId, stage: "to_vet", createdBy: u.email,
    data: { ...a, history: log({ ...a, history: [] }, u.name, `Added (${a.source})`) } });
  res.status(201).json({ id: leadId });
});
deskRoutes.patch("/leads/:id", async (req, res) => {
  const a = lead.parse(req.body);
  await getOrm().transaction(async tx => {
    const [row] = await tx.select().from(deskLeads).where(eq(deskLeads.id, id.parse(req.params.id))).for("update");
    if (!row) throw notFound("Lead not found.");
    const next = { ...row.data, ...a, rawText: a.rawText ?? row.data.rawText };
    const changes = leadChanges(row.data, next);
    if (!changes.length) return; // saved without changing anything: nothing to log
    await tx.update(deskLeads).set({ data: { ...next, history: log(row.data, req.user!.name, "Edited details", changes) } }).where(eq(deskLeads.id, row.id));
  });
  res.json({ ok: true });
});
deskRoutes.post("/leads/:id/book", async (req, res) => {
  const a = booking.parse(req.body);
  const u = req.user!;
  const agent = await findActiveUserByEmail(a.agentEmail);
  if (!agent || (agent.role !== "agent" && agent.role !== "admin")) throw badRequest("Pick an active agent.");
  if (a.apptStart < Date.now() - 5 * 60000) throw badRequest("That time is in the past.");
  await getOrm().transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`desk-booking:${a.agentEmail}`}))`);
    const [row] = await tx.select().from(deskLeads).where(eq(deskLeads.id, id.parse(req.params.id))).for("update");
    if (!row) throw notFound("Lead not found.");
    if (row.stage === "closed" || row.stage === "done") throw conflict("Reopen the lead before booking.");
    if (!row.data.phone && !row.data.email) throw badRequest("Add a phone or email before booking.");
    if (row.data.details.listedNow?.startsWith("Yes")) throw badRequest("This home is listed with another agent.");
    const [prefs] = await tx.select().from(deskAgents).where(eq(deskAgents.email, a.agentEmail));
    if (prefs?.profile.active === false) throw badRequest("This agent is not taking appointments.");
    const appointments = await tx.select().from(deskLeads).where(and(eq(deskLeads.agentEmail, a.agentEmail), inArray(deskLeads.stage, [...OPEN])));
    if (appointments.some(r => r.id !== row.id && r.data.apptStart !== undefined &&
      r.data.apptStart < a.apptStart + a.apptMinutes * 60000 &&
      r.data.apptStart + (r.data.apptMinutes ?? 60) * 60000 > a.apptStart)) throw conflict("This agent already has an appointment then.");
    const key = randomBytes(16).toString("hex");
    const { agentEmail, ...slot } = a;
    await tx.update(deskLeads).set({ stage: "booked", agentEmail, token: key,
      data: { ...row.data, ...slot, agentName: agent.name, bookedByName: u.name, bookedAt: Date.now(),
        respondedAt: undefined, outcome: undefined, outcomeAt: undefined, outcomeNote: undefined, declineReason: undefined,
        history: log(row.data, u.name, `Booked with ${agent.name}`) } }).where(eq(deskLeads.id, row.id));
    await enqueue("desk.notice", { id: row.id, kind: "booked", token: key }, new Date(), tx);
    // No answer in 30 minutes → the desk is told (a night booking counts from 8am).
    await enqueue("desk.notice", { id: row.id, kind: "reminder", token: key }, new Date(chicagoDaytime(Date.now() + 30 * 60000)), tx);
    // "How did it go?" 1 hour after it ends (daytime only); a rebook gets a new token, so old asks skip.
    await enqueue("desk.notice", { id: row.id, kind: "outcome", token: key }, new Date(chicagoDaytime(a.apptStart + (a.apptMinutes + 60) * 60000)), tx);
  });
  res.json({ ok: true });
});
deskRoutes.post("/leads/:id/outcome", async (req, res) => {
  await transition(id.parse(req.params.id), { user: req.user!, staffOutcome: true }, outcome.parse(req.body));
  res.json({ ok: true });
});
deskRoutes.post("/leads/:id/state", async (req, res) => {
  const { action, reason } = z.object({ action: z.enum(["cancel", "close", "reopen", "remove"]), reason: z.string().trim().max(300).optional() }).parse(req.body);
  const u = req.user!;
  if (action === "remove" && !can(u, "desk.delete")) throw forbidden();
  await getOrm().transaction(async tx => {
    const [row] = await tx.select().from(deskLeads).where(eq(deskLeads.id, id.parse(req.params.id))).for("update");
    if (!row) throw notFound("Lead not found.");
    if (action !== "cancel" && isOpen(row.stage)) throw conflict("Cancel the booking first.");
    if (action === "cancel" && !isOpen(row.stage) && row.stage !== "needs_agent") throw conflict("There is no open booking to cancel.");
    if (action === "remove") {
      await tx.delete(deskLeads).where(eq(deskLeads.id, row.id));
      return;
    }
    await tx.update(deskLeads).set({ stage: action === "close" ? "closed" : "to_vet", token: null,
      data: { ...row.data, closeReason: action === "close" ? reason : undefined,
        history: log(row.data, u.name, `${action === "cancel" ? "Cancelled booking" : action === "close" ? "Closed" : "Reopened"}${reason ? `: ${reason}` : ""}`) },
    }).where(eq(deskLeads.id, row.id));
    if (action === "cancel") await enqueue("desk.notice", { id: row.id, kind: "cancelled", token: null }, new Date(), tx);
  });
  res.json({ ok: true });
});
