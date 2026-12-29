// What "Pay by card" can pay, per order type, and what a confirmed card payment does: exactly what the
// payment confirmer's Received / Approve button does for Zelle (mailings start, Reels queue, ads marked paid).
//   payable(): who may pay, the amount and the order's payment code (the Zelle memo). Throws a readable error.
//   settle():  ok=false when the order no longer waits for that payment (already paid / cancelled) → refund.
import { and, eq, sql } from "drizzle-orm";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { lobKey } from "../../integrations/lob/lob.client.js";
import type { AuthUser } from "../../types/auth.js";
import { conflict, notFound } from "../../utils/http-error.js";
import { TIER_NAME } from "../ad-orders/ad-order.mail.js";
import * as adRepo from "../ad-orders/ad-order.repository.js";
import { wakeWorker } from "../cma-builder/worker-wake.js";
import { enqueue } from "../jobs/job.service.js";
import * as mailOrders from "../mailers/mail-order.service.js";
import { cardsAmount, JOB_SEND } from "../mailers/mail-order.service.js";
import { mailCampaigns, mailHouseholds } from "../mailers/mailer.model.js";
import * as mailRepo from "../mailers/mailer.repository.js";
import { reelOrders } from "../reel-studio/reel.model.js";
import { REEL_RENDER } from "../reel-studio/reel.service.js";
import * as listRepo from "../seller-lists/seller-list.repository.js";
import type { CardKind } from "./card-payment.model.js";
import { can } from "../../shared/permissions.js";

export type Payable = { code: string; amount: number; label: string; agentEmail: string; agentName: string; backPath: string };
export type Settled = { ok: true; next: string; lobCards: number } | { ok: false };

const lower = (e: string) => e.trim().toLowerCase();
const isStaff = (u: AuthUser) => can(u, "card_payments.manage");
const mayPay = (u: AuthUser, ...owners: (string | null | undefined)[]) => isStaff(u) || owners.some(o => o && lower(o) === lower(u.email));
const street = (address: string) => address.split(",")[0]!.trim();
const ZELLE_SENT = "You already told us you sent this by Zelle. It's being confirmed, so don't pay again.";
const NOTHING = "Nothing is waiting for payment on this order.";

// ---------- Seller lists (and their "Mail it for me" drops) ----------

async function listPayable(actor: AuthUser, id: string): Promise<Payable> {
  const o = await listRepo.findById(id);
  if (!o || !mayPay(actor, o.agentEmail, o.orderedByEmail)) throw notFound("List not found.");
  const p = o.payment;
  if (p?.status === "sent") throw conflict(ZELLE_SENT);
  if (!p || p.status !== "awaiting") throw conflict(NOTHING);
  const d = o.mail?.drops.find(x => x.code === p.code);
  const area = o.buildings?.length ? `${o.buildings.length} buildings` : `ZIP ${o.zips.join(", ")}`;
  return {
    code: p.code, amount: p.amount, agentEmail: o.agentEmail, agentName: o.agentName, backPath: "/seller-lists?tab=mine",
    label: d && d.account !== "own" ? `${d.cards} postcards, printed and mailed (${area})` : `Seller list (${area})`,
  };
}

async function listSettle(id: string, code: string, by: string): Promise<Settled> {
  const o = await listRepo.findById(id);
  if (!o?.payment || o.payment.code !== code || (o.payment.status !== "awaiting" && o.payment.status !== "sent")) return { ok: false };
  await listRepo.update(id, { payment: { ...o.payment, status: "confirmed", confirmedAt: new Date().toISOString(), confirmedBy: by, method: "card", note: undefined } });
  const started = o.mail ? await mailOrders.startDrop(id, "paid", by) : false;
  if (o.mail && !started) await mailOrders.tellAgentToMail(id); // on their own Lob account, they start it themselves
  const cards = o.mail?.drops.find(x => x.code === code)?.cards ?? 0;
  return { ok: true, next: started ? `Lob started mailing the ${cards} cards` : "List marked paid", lobCards: started ? cards : 0 };
}

// ---------- Standalone postcard mailings (own list) ----------

async function lobPayable(actor: AuthUser, id: string): Promise<Payable> {
  const c = await mailRepo.getCampaign(id);
  if (!c || !mayPay(actor, c.agentEmail)) throw notFound("Mailing not found.");
  if (c.orderId) throw conflict("Pay for this mailing from Seller Lists.");
  if (c.lobStatus !== "requested" || !c.lobAmount || !c.lobMemo) throw conflict("This mailing isn't waiting for payment.");
  return {
    code: c.lobMemo, amount: c.lobAmount, agentEmail: c.agentEmail, agentName: c.agentName, backPath: `/mailers?open=${encodeURIComponent(id)}`,
    label: `${c.households} postcards, printed and mailed (${c.name})`,
  };
}

/** Same as the confirmer's "approve" on a requested mailing (mailer.routes.ts). */
async function lobSettle(id: string, code: string, by: string): Promise<Settled> {
  const r = await getOrm().transaction(async tx => {
    const [c] = await tx.select().from(mailCampaigns).where(eq(mailCampaigns.id, id)).for("update");
    if (!c || c.orderId || c.lobStatus !== "requested" || c.lobMemo !== code) return null;
    // Paid, but the mailing can't start by itself: leave it "requested" + paid for the confirmer to approve.
    if (!lobKey("send") || !(await mailRepo.getCopyAddress(c.agentEmail))) {
      await tx.update(mailCampaigns).set({ lobPayment: "paid" }).where(eq(mailCampaigns.id, id));
      return { started: false, cards: c.households };
    }
    await tx.update(mailHouseholds).set({ lobError: null }).where(and(eq(mailHouseholds.campaignId, id), sql`${mailHouseholds.lobId} is null`));
    const run = c.lobRun + 1;
    await tx.update(mailCampaigns).set({
      lobStatus: "sending", lobRun: run, lobMode: config.lob.mode, lobApprovedAt: new Date(), lobApprovedBy: by, lobPayment: "paid",
      lobAmount: c.lobAmount ?? cardsAmount(c.households + 1), lobError: null, lobFailed: 0, copyError: null,
    }).where(eq(mailCampaigns.id, id));
    await enqueue(JOB_SEND, { campaignId: id, run }, new Date(), tx);
    return { started: true, cards: c.households };
  });
  if (!r) return { ok: false };
  if (r.started) await wakeWorker("card-paid mailing");
  return r.started
    ? { ok: true, next: `Lob started mailing the ${r.cards} cards`, lobCards: r.cards }
    : { ok: true, next: "Marked paid. Lob isn't set up (or the agent's copy address is missing), so approve the mailing in the Hub", lobCards: 0 };
}

// ---------- Reels (the order, and paid extra revisions) ----------

async function reelPayable(actor: AuthUser, id: string): Promise<Payable> {
  const [o] = await getOrm().select().from(reelOrders).where(eq(reelOrders.id, id));
  if (!o || !mayPay(actor, o.owner)) throw notFound("Reel order not found.");
  if (o.payments.some(p => p.status === "sent")) throw conflict(ZELLE_SENT);
  const p = o.payments.find(x => x.status === "awaiting");
  if (!p || o.status === "cancelled") throw conflict(NOTHING);
  if (p.test) throw conflict("This is a test order. Use “Mark test payment sent” instead.");
  return {
    code: p.code, amount: p.amount / 100, agentEmail: o.owner, agentName: o.agentName, backPath: "/reels?tab=mine",
    label: p.kind === "revision" ? "Extra Reel revision" : `Reel (${o.tier})`,
  };
}

/** Same as the confirmer's "Received" in reel.service transition("confirm"): confirm, then queue the render. */
async function reelSettle(id: string, code: string, by: string): Promise<Settled> {
  return getOrm().transaction(async tx => {
    const [o] = await tx.select().from(reelOrders).where(eq(reelOrders.id, id)).for("update");
    const p = o?.payments.find(x => x.code === code && (x.status === "awaiting" || x.status === "sent"));
    if (!o || !p || o.status === "cancelled") return { ok: false } as const;
    const now = new Date();
    const generation = o.generation + 1;
    await tx.update(reelOrders).set({
      payments: o.payments.map(x => (x.code === code ? { ...x, status: "confirmed" as const, confirmedAt: +now, confirmedBy: by, method: "card" as const, note: undefined } : x)),
      generation, status: "queued", stage: null, statusNote: null, queuedAt: now, question: null, updatedAt: now,
    }).where(eq(reelOrders.id, id));
    await enqueue(REEL_RENDER, { id, generation }, now, tx);
    return { ok: true, next: "The Reel is in line for editing", lobCards: 0 } as const;
  });
}

// ---------- Pay-ahead ad orders ----------

const BILLABLE = ["approved", "live", "done"];
const adCode = (id: string) => `AD-${id.slice(-6).toUpperCase()}`;

async function adPayable(actor: AuthUser, id: string): Promise<Payable> {
  const o = await adRepo.findOrder(id);
  if (!o || !mayPay(actor, o.agentEmail, o.orderedByEmail)) throw notFound("Order not found.");
  if (o.payment !== "ahead" || o.paymentStatus !== "unpaid" || !BILLABLE.includes(o.status)) throw conflict(NOTHING);
  return {
    code: adCode(id), amount: o.total, agentEmail: o.agentEmail, agentName: o.agentName, backPath: "/ad-orders",
    label: `${TIER_NAME[o.tier] ?? o.tier} ad package (${street(o.address)})`,
  };
}

async function adSettle(id: string, code: string, by: string): Promise<Settled> {
  const o = await adRepo.findOrder(id);
  if (!o || adCode(id) !== code || o.paymentStatus !== "unpaid" || !BILLABLE.includes(o.status)) return { ok: false };
  const now = new Date();
  await adRepo.updateOrder(id, {
    paymentStatus: "paid", settledAt: now,
    paymentNote: [o.paymentNote, `${now.toISOString().slice(0, 10)} ${by}: paid`].filter(Boolean).join("\n"),
  });
  return { ok: true, next: "Ad order marked paid", lobCards: 0 };
}

export const PAYABLE: Record<CardKind, (actor: AuthUser, id: string) => Promise<Payable>> = { list: listPayable, lob: lobPayable, reel: reelPayable, ad: adPayable };
export const SETTLE: Record<CardKind, (id: string, code: string, by: string) => Promise<Settled>> = { list: listSettle, lob: lobSettle, reel: reelSettle, ad: adSettle };
