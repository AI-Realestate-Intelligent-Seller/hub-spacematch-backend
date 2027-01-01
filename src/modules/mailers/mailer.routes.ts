import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, or, sql } from "drizzle-orm";
import { Router } from "express";
import { z } from "zod";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { requireAuth } from "../../middlewares/auth.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, conflict, forbidden, notFound, serviceUnavailable } from "../../utils/http-error.js";
import { wakeWorker } from "../cma-builder/worker-wake.js";
import { enqueue } from "../jobs/job.service.js";
import { lobFor, ownLob } from "../lob-connections/lob-connection.service.js";
import { findActiveUserByEmail } from "../users/user.service.js";
import { CARD_PRICE } from "./mail-order.mail.js";
import { cardsAmount, JOB_PROOF, JOB_SEND, lobMonth } from "./mail-order.service.js";
import { mailCampaigns, mailHouseholds, type MailCampaign, type MailHousehold } from "./mailer.model.js";
import { draftOneHome } from "./one-home.service.js";
import * as repo from "./mailer.repository.js";
import { can } from "../../shared/permissions.js";

const designs = ["staging", "value", "launch", "team", "buyers", "netsheet", "market", "spring"] as const;
const status = z.enum(["draft", "print_requested", "mailed"]);
const home = z.object({
  nameLine: z.string().trim().min(1).max(120), who: z.string().trim().max(120),
  mailAddr: z.string().trim().min(1).max(160), mailCity: z.string().trim().min(1).max(80),
  mailState: z.string().trim().regex(/^[A-Z]{2}$/), mailZip: z.string().trim().regex(/^\d{5}(-\d{4})?$/),
  propAddr: z.string().trim().min(1).max(200), propShort: z.string().trim().max(160),
});
const createInput = z.object({
  name: z.string().trim().min(1).max(80), design: z.enum(designs), agentEmail: z.email(),
  requestId: z.uuid(), homes: z.array(home).max(2000), wisePelican: z.boolean().default(false),
}).refine(a => a.wisePelican || a.homes.length > 0, "Add the mailing list first.");
const draftInput = z.object({
  street: z.string().trim().min(3, "Add the street address.").max(120), city: z.string().trim().min(1, "Add the city.").max(60),
  state: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, "Use the two-letter state."),
  zip: z.string().trim().regex(/^\d{5}(-\d{4})?$/, "Use a 5-digit ZIP code."),
  agentEmail: z.email().transform(e => e.toLowerCase()).optional(),
}).strict();
const action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("wise-pelican") }),
  z.object({ action: z.literal("print"), note: z.string().trim().max(1000).optional() }),
  z.object({ action: z.literal("status"), status, cost: z.number().min(0).max(1e8).optional() }),
  z.object({ action: z.literal("proof") }),
  z.object({ action: z.literal("request") }),
  z.object({ action: z.literal("cancel") }),
  z.object({ action: z.literal("approve"), payment: z.enum(["paid", "waived"]) }),
]);

const isStaff = (u: AuthUser) => can(u, "mailers.manage");
const canConfirm = (u: AuthUser) => config.reelStudio.confirmers.includes(u.email.toLowerCase());
const own = (u: AuthUser) => or(eq(mailCampaigns.agentEmail, u.email.toLowerCase()), eq(mailCampaigns.createdByEmail, u.email.toLowerCase()));
const allowed = (u: AuthUser, id: string) => and(eq(mailCampaigns.id, id), isStaff(u) ? undefined : own(u));
const baseUrl = () => `${config.appUrl}/v/`;
const sharedCode = () => randomBytes(4).toString("hex").toUpperCase();
const present = (c: MailCampaign) => ({
  ...c, _id: c.id, _creationTime: c.createdAt.getTime(),
  status: c.lobStatus === "sent" && c.lobMode === "live" ? "mailed" : c.status,
  mailedOn: c.mailedOn ?? (c.lobStatus === "sent" && c.lobMode === "live" ? c.lobApprovedAt?.toISOString().slice(0, 10) : undefined),
});
const presentHome = (h: MailHousehold) => ({ ...h, _id: h.id, lastScanAt: h.lastScanAt?.getTime(), leadAt: h.leadAt?.getTime() });

export const mailersRoutes = Router();
mailersRoutes.use(requireAuth, (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});
mailersRoutes.use((_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});
mailersRoutes.get("/", async (req, res) => {
  const actor = req.user!;
  const campaigns = await getOrm().select().from(mailCampaigns)
    .where(req.query.scope === "all" && isStaff(actor) ? undefined : own(actor))
    .orderBy(desc(mailCampaigns.createdAt)).limit(300);
  res.json({ campaigns: campaigns.map(present) });
});

mailersRoutes.get("/lob", async (req, res) => {
  const [m, own] = await Promise.all([lobMonth(), ownLob(req.user!.email)]);
  // own: this person's own Lob account. A new proof of their mailing then uses it, and Lob bills them.
  res.json({ ...m, own, email: req.user!.email.toLowerCase(), canConfirm: canConfirm(req.user!), price: CARD_PRICE, monthCards: m.cards, zelleTo: config.reelStudio.recipient ?? "" });
});

mailersRoutes.post("/", async (req, res) => {
  const u = req.user!;
  const a = createInput.parse(req.body);
  const email = a.agentEmail.toLowerCase();
  if (u.role === "guest" || (!isStaff(u) && email !== u.email.toLowerCase())) throw forbidden();
  const agent = await findActiveUserByEmail(email);
  if (!agent || (agent.role !== "agent" && agent.role !== "broker" && agent.role !== "admin")) throw badRequest("Pick an active agent.");
  await getOrm().transaction(async tx => {
    const [added] = await tx.insert(mailCampaigns).values({
      id: a.requestId, name: a.name, design: a.design, agentEmail: email, agentName: agent.name,
      createdByEmail: u.email.toLowerCase(), households: a.homes.length, wpCode: a.wisePelican ? sharedCode() : null,
    }).onConflictDoNothing({ target: mailCampaigns.id }).returning();
    if (!added) {
      const [existing] = await tx.select().from(mailCampaigns).where(eq(mailCampaigns.id, a.requestId));
      if (existing?.createdByEmail !== u.email.toLowerCase()) throw conflict("A mailing already exists with this ID.");
      return;
    }
    for (let offset = 0; offset < a.homes.length; offset += 250) {
      let pending = a.homes.slice(offset, offset + 250).map((h, index) => ({ ...h, id: `${a.requestId}-${String(offset + index).padStart(4, "0")}`, campaignId: a.requestId }));
      for (let retry = 0; pending.length && retry < 5; retry++) {
        const inserted = await tx.insert(mailHouseholds).values(pending.map(h => ({ ...h, code: repo.newCode() })))
          .onConflictDoNothing({ target: mailHouseholds.code }).returning({ id: mailHouseholds.id });
        const ids = new Set(inserted.map(h => h.id));
        pending = pending.filter(h => !ids.has(h.id));
      }
      if (pending.length) throw conflict("Could not assign every QR code. Try saving again.");
    }

  });
  const households = await getOrm().select().from(mailHouseholds).where(eq(mailHouseholds.campaignId, a.requestId)).orderBy(asc(mailHouseholds.id));
  res.status(201).json({ id: a.requestId, baseUrl: baseUrl(), households: households.map(presentHome) });
});

// One home, no mailing list: a draft the agent finishes in Postcards. Nothing is mailed or charged.
mailersRoutes.post("/draft", async (req, res) => {
  const u = req.user!;
  const a = draftInput.parse(req.body);
  if (u.role === "guest") throw forbidden();
  const agent = await findActiveUserByEmail(a.agentEmail ?? u.email);
  if (!agent || !["agent", "broker", "admin"].includes(agent.role)) throw badRequest("Pick an active agent.");
  const made = await draftOneHome(u, { email: agent.email.toLowerCase(), name: agent.name }, a);
  res.status(201).json({ ...made, url: `/mailers?open=${made.campaignId}` });
});

mailersRoutes.get("/:id", async (req, res) => {
  const id = req.params.id;
  const [campaign] = await getOrm().select().from(mailCampaigns).where(allowed(req.user!, id));
  if (!campaign) throw notFound("Mailing not found.");
  res.json({ campaign: present(campaign), households: (await repo.homesOf(id)).map(presentHome), baseUrl: baseUrl(), isAdmin: req.user!.role === "admin" });
});

mailersRoutes.post("/:id/actions", async (req, res) => {
  const id = req.params.id;
  const u = req.user!;
  const a = action.parse(req.body);
  const result = await getOrm().transaction(async tx => {
    const [c] = await tx.select().from(mailCampaigns).where(allowed(u, id)).for("update");
    if (!c) throw notFound("Mailing not found.");
    if (u.role === "guest") throw forbidden();
    if (c.orderId) throw conflict("Manage this mailing through Seller Lists.");
    if (c.listingId) throw conflict("These cards are delivered by hand. Print them from the listing.");
    const save = (patch: Partial<MailCampaign>) => tx.update(mailCampaigns).set(patch).where(eq(mailCampaigns.id, id));
    const queue = (kind: string, extra: Record<string, unknown> = {}) => enqueue(kind, { campaignId: id, ...extra }, new Date(), tx);
    switch (a.action) {
      case "wise-pelican": {
        const code = c.wpCode ?? sharedCode();
        if (!c.wpCode) await save({ wpCode: code });
        return { code, baseUrl: baseUrl() };
      }
      case "status":
        if (c.lobStatus === "sending" || c.lobStatus === "requested" || c.lobStatus === "proofing") throw conflict("Finish or cancel the Lob step first.");
        await save({ status: a.cost === undefined ? a.status : c.status, ...(a.status === "mailed" ? { mailedOn: c.mailedOn ?? new Date().toISOString().slice(0, 10) } : {}), ...(a.cost !== undefined ? { cost: Math.round(a.cost * 100) / 100 } : {}) });
        break;
      case "print":
        if (!c.households || c.status !== "draft" || (c.lobStatus && c.lobStatus !== "proof")) throw conflict("This mailing is not ready for print.");
        await save({ status: "print_requested", note: a.note });
        await queue("mail.campaign-notify", { reason: "print" });
        break;
      case "proof": {
        // Each new proof ties the mailing to the agent's own Lob account if they have one, else to the office's.
        const lobAccount = (await ownLob(c.agentEmail)) ? ("own" as const) : null;
        if (!(await lobFor({ ...c, lobAccount }, "proof")).key) throw serviceUnavailable("Lob test proofs are unavailable.");
        if (!c.households || c.status !== "draft" || (c.lobStatus && c.lobStatus !== "proof")) throw conflict("This mailing is not ready for a proof.");
        await save({ lobStatus: "proofing", lobAccount, lobError: null });
        await queue(JOB_PROOF);
        break;
      }
      case "request":
        if (c.lobAccount === "own") throw conflict("There's nothing to pay to the office: Lob bills your own account. Tap “Mail it now”.");
        if (!config.reelStudio.recipient || !config.reelStudio.confirmers.length) throw serviceUnavailable("Mailing payments are unavailable.");
        if (c.lobStatus !== "proof" || c.status !== "draft" || !(await repo.getCopyAddress(c.agentEmail))) throw conflict("Review the proof and add your copy address first.");
        await save({ lobStatus: "requested", lobMemo: `MAIL-${c.id.slice(-8).toUpperCase()}`, lobAmount: cardsAmount(c.households + 1) });
        await queue("mail.campaign-notify", { reason: "payment" });
        break;
      case "cancel":
        if (c.lobStatus !== "requested") throw conflict("This mailing is not waiting for payment.");
        await save({ lobStatus: "proof", lobMemo: null, lobAmount: null });
        break;
      case "approve": {
        const own = c.lobAccount === "own"; // Lob bills the agent, so only they say go
        if (own ? u.email.toLowerCase() !== c.agentEmail.toLowerCase() : !canConfirm(u)) throw forbidden();
        const lob = await lobFor(c, "send");
        if (!lob.key) throw own ? conflict(lob.missing) : serviceUnavailable("Lob mailing is unavailable.");
        if (c.status !== "draft" || !(c.lobStatus === "requested" || c.lobStatus === "failed" || (c.lobStatus === "proof" && (own || a.payment === "waived")))) throw conflict("This mailing cannot be sent now.");
        if (!(await repo.getCopyAddress(c.agentEmail))) throw conflict("Add the agent's copy address before mailing.");
        if (c.lobStatus === "failed") {
          await tx.update(mailHouseholds).set({ lobError: null }).where(and(eq(mailHouseholds.campaignId, id), sql`${mailHouseholds.lobId} is null`));
        }
        const run = c.lobRun + 1;
        await save({ lobStatus: "sending", lobRun: run, lobMode: lob.mode, lobApprovedAt: new Date(), lobApprovedBy: u.email, lobPayment: own ? "waived" : c.lobPayment ?? a.payment, lobAmount: own ? 0 : c.lobAmount ?? cardsAmount(c.households + 1), lobError: null, lobFailed: 0, copyError: null });
        await queue(JOB_SEND, { run });
        break;
      }
    }
    return { ok: true };
  });
  if (a.action === "approve" || a.action === "proof") await wakeWorker("standalone mailing");
  res.json(result);
});

mailersRoutes.delete("/:id", async (req, res) => {
  if (req.user!.role === "guest") throw forbidden();
  const removed = await getOrm().delete(mailCampaigns).where(and(
    allowed(req.user!, req.params.id), sql`${mailCampaigns.orderId} is null`,
    eq(mailCampaigns.status, "draft"), eq(mailCampaigns.scans, 0), eq(mailCampaigns.leads, 0),
    sql`(${mailCampaigns.lobStatus} is null or ${mailCampaigns.lobStatus} = 'proof')`,
  )).returning({ id: mailCampaigns.id });
  if (!removed.length) throw conflict("Only unused standalone drafts can be deleted.");
  res.json({ ok: true });
});
