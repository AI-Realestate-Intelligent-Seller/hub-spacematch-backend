// Seller lists, agent and staff side: order, see my lists, cancel, pay by Zelle; staff queue, confirm, waive.
// Building the list runs in the worker (seller-list.build.ts). Was convex/sellerLists.ts.
// Not here yet: "Mail it for me" (Lob) and card payments (Stripe) — later phases.
import { config } from "../../config/index.js";
import { signedDownloadUrl } from "../../integrations/storage/storage.client.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, conflict, forbidden, notFound } from "../../utils/http-error.js";
import { wakeWorker } from "../cma-builder/worker-wake.js";
import { enqueueUnique } from "../jobs/job.service.js";
import { ownLob } from "../lob-connections/lob-connection.service.js";
import { getSetting, setSetting } from "../settings/setting.service.js";
import { findActiveUserByEmail, listAssignableAgents } from "../users/user.service.js";
import { areaOf, money, notify } from "./seller-list.mail.js";
import type { Building, SellerListOrder } from "./seller-list.model.js";
import * as repo from "./seller-list.repository.js";
import type { PlaceInput } from "./seller-list.validation.js";
import { coversZip } from "./sources/cook-county.js";
import * as mailRepo from "../mailers/mailer.repository.js";
import * as mailOrders from "../mailers/mail-order.service.js";
import { can } from "../../shared/permissions.js";

export const JOB_BUILD = "sellerLists.build";
export const MAX_ZIPS = 3;
export const MAX_BUILDINGS = 10;
export const PRICE_PER_ZIP = 5; // Michael 2026-11-01: $5 per ZIP, first list free
export const MAX_OPEN_ORDERS = 2;
const SEQ_KEY = "sellerLists:seq";
export const SOURCE_LABEL = "Cook County public records";

export const STATUS_LABEL: Record<string, string> = {
  queued: "In line",
  building: "Building your list",
  delivered: "Ready",
  failed: "Couldn't build it",
  cancelled: "Cancelled",
};

const isStaff = (u: AuthUser) => can(u, "seller_lists.manage");
/** REEL_PAYMENT_CONFIRMERS confirm Zelle payments (as for Reels); with none set, admins do. */
const canConfirm = (u: AuthUser) =>
  isStaff(u) && (config.reelStudio.confirmers.length ? config.reelStudio.confirmers.includes(u.email.toLowerCase()) : u.role === "admin");
export const priceFor = (zipCount: number) => PRICE_PER_ZIP * Math.max(1, zipCount);

/** Staff may act for an agent ("Order for"); everyone else acts for themselves. */
async function subject(actor: AuthUser, as?: string): Promise<{ email: string; name: string }> {
  if (!as || !isStaff(actor) || as.toLowerCase() === actor.email.toLowerCase()) return { email: actor.email.toLowerCase(), name: actor.name };
  const u = await findActiveUserByEmail(as.toLowerCase());
  if (!u) throw badRequest("That agent isn't in the Hub.");
  return { email: u.email.toLowerCase(), name: u.name };
}

async function own(actor: AuthUser, id: string): Promise<SellerListOrder> {
  const o = await repo.findById(id);
  const me = actor.email.toLowerCase();
  if (!o || !(isStaff(actor) || o.agentEmail === me || o.orderedByEmail === me)) throw notFound("List not found.");
  return o;
}

async function nextCode(email: string): Promise<string> {
  const n = (Number(await getSetting<number>(SEQ_KEY, 1000)) || 1000) + 1;
  await setSetting(SEQ_KEY, n, email);
  return `SL-${n}`;
}

/** How an order looks to the page: signed file links, status label, place in line. Costs stay staff-only. */
async function view(o: SellerListOrder, open?: Pick<SellerListOrder, "id">[]) {
  const files = await Promise.all(
    o.files.map(async f => ({ kind: f.kind, name: f.name, size: f.size, url: await signedDownloadUrl(f.key, 3600, f.name).catch(() => null) })),
  );
  const pos = open ? open.findIndex(x => x.id === o.id) : -1;
  return {
    id: o.id,
    code: o.code,
    agentEmail: o.agentEmail,
    agentName: o.agentName,
    zips: o.zips,
    buildings: o.buildings ?? null,
    filters: o.filters,
    status: o.status,
    statusLabel: STATUS_LABEL[o.status] ?? o.status,
    statusNote: o.statusNote,
    source: o.source,
    free: o.free,
    homes: o.homes,
    summary: o.summary,
    files,
    price: o.price,
    payment: o.payment ?? null,
    mail: o.mail ?? null,
    queueAhead: o.status === "queued" && pos >= 0 ? pos : null,
    queuedAt: o.queuedAt,
    pickedUpAt: o.pickedUpAt,
    deliveredAt: o.deliveredAt,
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
  };
}

// ---------- Agent side ----------

/** GET /seller-lists/config */
export async function getConfig(actor: AuthUser, as?: string) {
  const who = await subject(actor, as);
  const [mine, own] = await Promise.all([repo.listByAgent(who.email, 200), ownLob(who.email)]);
  return {
    isStaff: isStaff(actor),
    canConfirm: canConfirm(actor),
    toConfirm: canConfirm(actor) ? await repo.countPaymentsToConfirm() : 0,
    zelleTo: config.reelStudio.recipient ?? "",
    firstFree: !mine.some(o => o.status !== "cancelled" && o.status !== "failed"),
    unpaid: mine.filter(o => o.payment?.status === "awaiting").map(o => ({ id: o.id, code: o.payment!.code, amount: o.payment!.amount })),
    open: mine.filter(o => o.status === "queued" || o.status === "building").length,
    maxOpen: MAX_OPEN_ORDERS,
    agents: isStaff(actor) ? (await listAssignableAgents()).map(a => ({ name: a.name, email: a.email })) : [],
    pricePerZip: PRICE_PER_ZIP,
    cardPrice: mailOrders.CARD_PRICE,
    mailTops: mailOrders.MAIL_TOPS,
    seriesDrops: mailOrders.SERIES_DROPS,
    gapDays: mailOrders.SERIES_GAP_DAYS,
    // own: the agent's own Lob account mails the cards and Lob bills them, so the Hub charges only the list.
    lob: { configured: !!config.lob.testKey || !!own, mode: own?.mode ?? config.lob.mode, own: !!own },
    maxZips: MAX_ZIPS,
    maxBuildings: MAX_BUILDINGS,
    source: SOURCE_LABEL,
  };
}

/** GET /seller-lists/zip/:zip → can we build a list for this ZIP? (Cook County only for now.) */
export async function checkZip(zip: string) {
  const covered = await coversZip(zip).catch(() => null);
  return { zip, covered, message: covered === false ? `${zip} isn't in Cook County. Lists come from Cook County public records for now.` : null };
}

function cleanZips(raw: string[]) {
  const zips = [...new Set(raw.map(z => String(z).trim()).filter(Boolean))];
  if (!zips.length) throw badRequest("Add at least one ZIP code.");
  if (zips.length > MAX_ZIPS) throw badRequest(`Up to ${MAX_ZIPS} ZIP codes per list. Place another order for more.`);
  return zips;
}

/** Street addresses with a number, each with its ZIP; duplicates dropped. */
function cleanBuildings(raw: Building[]) {
  const seen = new Set<string>();
  const out: Building[] = [];
  for (const b of raw) {
    const address = b.address.trim().replace(/\s+/g, " ").split(",")[0]!.slice(0, 120);
    const zip = b.zip.trim();
    if (!address && !zip) continue;
    if (!/^\d+[A-Za-z]?\s+\S/.test(address)) throw badRequest(`"${address || "(blank)"}" needs a street number and street name, like 2800 N Lake Shore Dr.`);
    if (!/^\d{5}$/.test(zip)) throw badRequest(`Add the 5-digit ZIP code for ${address}.`);
    const key = `${address.toLowerCase()}|${zip}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ address, zip });
  }
  if (!out.length) throw badRequest("Add at least one building address.");
  if (out.length > MAX_BUILDINGS) throw badRequest(`Up to ${MAX_BUILDINGS} building addresses per order. Place another order for more.`);
  if (new Set(out.map(b => b.zip)).size > MAX_ZIPS) throw badRequest(`The buildings in one order can sit in up to ${MAX_ZIPS} ZIP codes.`);
  return out;
}

/** POST /seller-lists */
export async function place(actor: AuthUser, a: PlaceInput) {
  const who = await subject(actor, a.as);
  const buildings = a.buildings?.length ? cleanBuildings(a.buildings) : undefined;
  const zips = buildings ? [...new Set(buildings.map(b => b.zip))] : cleanZips(a.zips);
  if (!buildings && a.years === 0) throw badRequest("Pick how long they've owned the home.");
  if (a.mail) {
    if (!config.lob.testKey && !(await ownLob(who.email))) throw badRequest("Mailing isn't set up yet (Lob). Order just the list for now.");
    if (!buildings && !mailOrders.MAIL_TOPS.includes(a.top)) throw badRequest("Pick how many homes to mail per ZIP (200, 400 or 800).");
    if (!(await mailRepo.getCopyAddress(who.email))) throw badRequest("Add the address where your own copy of each card should go.");
  }
  const notCovered: string[] = [];
  for (const z of zips) if ((await coversZip(z).catch(() => true)) === false) notCovered.push(z);
  if (notCovered.length)
    throw badRequest(`${notCovered.join(", ")} ${notCovered.length > 1 ? "aren't" : "isn't"} in Cook County. Lists come from Cook County public records for now.`);
  const mine = await repo.listByAgent(who.email, 200);
  const unpaid = mine.find(o => o.payment?.status === "awaiting");
  if (unpaid) throw badRequest(`Pay for list ${unpaid.payment!.code} (${money(unpaid.payment!.amount)}) first, then order the next one.`);
  if (mine.filter(o => o.status === "queued" || o.status === "building").length >= MAX_OPEN_ORDERS)
    throw badRequest(`You already have ${MAX_OPEN_ORDERS} lists in line. Order more once one is ready.`);
  const free = !(await repo.hasRealOrder(who.email));
  const now = new Date();
  const o = await repo.insert({
    code: await nextCode(actor.email),
    agentEmail: who.email,
    agentName: who.name,
    orderedByEmail: actor.email.toLowerCase(),
    zips,
    buildings: buildings ?? null,
    filters: { years: a.years, types: buildings ? "condo" : a.types, top: buildings ? 0 : a.top, skipTrusts: a.skipTrusts },
    status: "queued",
    statusNote: "In line",
    free,
    files: [],
    queuedAt: now,
    ...(a.mail ? { mail: { mode: a.mail, drops: [] } } : {}),
  });
  await enqueueUnique(JOB_BUILD, { orderId: o.id }, "orderId");
  await wakeWorker("seller list");
  if (free) await notify(o, "free");
  return view(o);
}

/** GET /seller-lists/mine */
export async function mine(actor: AuthUser, as?: string) {
  const who = await subject(actor, as);
  const [rows, open] = await Promise.all([repo.listByAgent(who.email), repo.listOpen()]);
  return { items: await Promise.all(rows.map(o => view(o, open))) };
}

export async function mailerCsv(actor: AuthUser, id: string) {
  const order = await own(actor, id);
  const file = order.files.find(file => file.kind === "details");
  if (order.status !== "delivered" || !file) throw notFound("The mailing list is not available to download.");
  const url = await signedDownloadUrl(file.key, 3600, file.name);
  return { url, name: file.name, code: order.code, zips: order.zips, buildings: order.buildings, agentName: order.agentName };
}

/** POST /seller-lists/:id/cancel (only while it's still in line) */
export async function cancel(actor: AuthUser, id: string) {
  await own(actor, id);
  const o = await repo.transition(id, ["queued"], { status: "cancelled", statusNote: "Cancelled" });
  if (!o) throw conflict("Only lists still in line can be cancelled.");
  return view(o);
}

/** POST /seller-lists/:id/sent: "I sent it" (Zelle). */
export async function markSent(actor: AuthUser, id: string) {
  const o = await own(actor, id);
  if (o.payment?.status !== "awaiting") throw badRequest("Nothing is waiting for payment on this list.");
  const row = await repo.update(id, { payment: { ...o.payment, status: "sent", sentAt: new Date().toISOString(), note: undefined } });
  await notify(row!, "sent");
  return view(row!);
}

// ---------- Staff ----------

/** GET /seller-lists/orders: every order, with totals. */
export async function queue(actor: AuthUser) {
  if (!isStaff(actor)) throw forbidden("Staff only.");
  const [rows, open] = await Promise.all([repo.listRecent(), repo.listOpen()]);
  const paid = rows.reduce((s, o) => s + (o.payment?.status === "confirmed" ? o.payment.amount : 0), 0);
  const owed = rows.filter(o => o.payment && (o.payment.status === "awaiting" || o.payment.status === "sent")).reduce((s, o) => s + (o.payment?.amount ?? 0), 0);
  return {
    orders: await Promise.all(rows.map(o => view(o, open))),
    totals: { delivered: rows.filter(o => o.status === "delivered").length, homes: rows.reduce((s, o) => s + (o.homes ?? 0), 0), paid, owed },
    canConfirm: canConfirm(actor),
  };
}

/** POST /seller-lists/:id/payment { received, note? }: the Zelle arrived, or it didn't. */
export async function confirmPayment(actor: AuthUser, id: string, received: boolean, note?: string) {
  if (!canConfirm(actor)) throw forbidden("Only the payment confirmers can do this.");
  const o = await repo.findById(id);
  if (!o?.payment || (o.payment.status !== "sent" && o.payment.status !== "awaiting")) throw conflict("That payment is already handled.");
  const now = new Date().toISOString();
  const zelle = config.reelStudio.recipient;
  const row = await repo.update(id, {
    payment: received
      ? { ...o.payment, status: "confirmed", confirmedAt: now, confirmedBy: actor.email, note: undefined }
      : {
          ...o.payment,
          status: "awaiting",
          note: note?.trim() || `We couldn't find a Zelle with memo ${o.payment.code} yet. Check it went to ${zelle ?? "the right account"}, then tap "I sent it" again.`,
        },
  });
  if (!received) await notify(row!, "rejected");
  else if (row!.mail && !(await mailOrders.startDrop(id, "paid", actor.name || actor.email))) await mailOrders.tellAgentToMail(id); // Lob mails the ready cards
  return view((await repo.findById(id))!);
}

/** POST /seller-lists/:id/waive: no charge for this list. */
export async function waive(actor: AuthUser, id: string) {
  if (!canConfirm(actor)) throw forbidden("Only the payment confirmers can waive a charge.");
  const o = await repo.findById(id);
  if (!o?.payment || o.payment.status === "confirmed" || o.payment.status === "waived") throw conflict("Nothing to waive.");
  const row = await repo.update(id, { payment: { ...o.payment, status: "waived", confirmedAt: new Date().toISOString(), confirmedBy: actor.email } });
  // "Mail it for me": waiving (or a confirmer's own "Mail it now") starts the Lob mailing too.
  if (row!.mail && !(await mailOrders.startDrop(id, "waived", actor.name || actor.email))) await mailOrders.tellAgentToMail(id);
  return view((await repo.findById(id))!);
}

/** POST /seller-lists/:id/admin-cancel { note? } */
export async function adminCancel(actor: AuthUser, id: string, note?: string) {
  if (!isStaff(actor)) throw forbidden("Staff only.");
  const o = await repo.transition(id, ["queued", "building", "failed"], { status: "cancelled", statusNote: note?.trim() || "Cancelled by SpaceMatch" });
  if (!o) throw conflict("Only lists that aren't delivered can be cancelled.");
  return view(o);
}

/** POST /seller-lists/:id/retry: a failed list goes back in line. */
export async function retry(actor: AuthUser, id: string) {
  if (!isStaff(actor)) throw forbidden("Staff only.");
  const o = await repo.transition(id, ["failed"], { status: "queued", statusNote: "In line (retry)", attempts: 0, queuedAt: new Date() });
  if (!o) throw conflict("Only failed lists can be retried.");
  await enqueueUnique(JOB_BUILD, { orderId: o.id }, "orderId");
  await wakeWorker("seller list retry");
  return view(o);
}

// ---------- "Mail it for me" ----------

/** GET /seller-lists/:id/mail: drops, cards, proofs, progress. */
export async function mailFor(actor: AuthUser, id: string) {
  return mailOrders.forOrder(await own(actor, id));
}

/** POST /seller-lists/:id/stop-series */
export async function stopSeries(actor: AuthUser, id: string) {
  await own(actor, id);
  if (!(await mailOrders.stopSeries(id))) throw badRequest("This isn't a mailing series.");
  return view((await repo.findById(id))!);
}

/** POST /seller-lists/:id/cancel-mailing: don't mail card 1 (before paying). */
export async function cancelMailing(actor: AuthUser, id: string) {
  await own(actor, id);
  if (!(await mailOrders.cancelMailing(id))) throw conflict("This mailing can't be cancelled now.");
  return view((await repo.findById(id))!);
}

/** POST /seller-lists/:id/mail-now: the agent mails the ready cards from their own Lob account. Nobody else can: Lob bills them. */
export async function mailNow(actor: AuthUser, id: string) {
  const o = await own(actor, id);
  if (o.agentEmail !== actor.email.toLowerCase()) throw forbidden("Only the agent can mail from their own Lob account.");
  const started = await mailOrders.mailNow(o, actor.name || actor.email).catch(e => {
    throw conflict(String((e as Error).message ?? e));
  });
  if (!started) throw conflict("These cards are already on their way.");
  return view((await repo.findById(id))!);
}

/** POST /seller-lists/:id/retry-drop (payment confirmers, and the agent when it's their own Lob account) */
export async function retryDrop(actor: AuthUser, id: string) {
  const o = await own(actor, id);
  const theirs = o.agentEmail === actor.email.toLowerCase() && o.mail?.drops.some(d => d.status === "failed" && d.account === "own");
  if (!theirs && !canConfirm(actor)) throw forbidden("Only the payment confirmers can retry a mailing.");
  const message = await mailOrders.retryDrop(id, actor.name || actor.email).catch(e => {
    throw badRequest(String((e as Error).message ?? e));
  });
  return { message, order: await view((await repo.findById(id))!) };
}

/** GET /seller-lists/lob-month (staff): live cards this month vs Lob's free plan. */
export async function lobMonth(actor: AuthUser) {
  if (!isStaff(actor)) throw forbidden("Staff only.");
  return mailOrders.lobMonth();
}

/** GET /seller-lists/copy-address?as=: where the agent's own copy of each card goes. */
export async function getCopyAddress(actor: AuthUser, as?: string) {
  const who = await subject(actor, as);
  const a = await mailRepo.getCopyAddress(who.email);
  return { email: who.email, address: a ? { line1: a.line1, line2: a.line2 ?? undefined, city: a.city, state: a.state, zip: a.zip } : null };
}

/** PUT /seller-lists/copy-address */
export async function saveCopyAddress(actor: AuthUser, a: { agentEmail?: string; line1: string; line2?: string; city: string; state: string; zip: string }) {
  const who = await subject(actor, a.agentEmail);
  const line1 = a.line1.replace(/\s+/g, " ").trim();
  const state = a.state.toUpperCase();
  if (!/\d/.test(line1) || line1.length < 5) throw badRequest("Enter the street address (number and street).");
  if (a.city.trim().length < 2) throw badRequest("Enter the city.");
  if (!/^[A-Z]{2}$/.test(state)) throw badRequest("Enter the 2-letter state.");
  if (!/^\d{5}(-\d{4})?$/.test(a.zip)) throw badRequest("Enter a 5-digit ZIP.");
  await mailRepo.saveCopyAddress({ email: who.email, name: who.name, line1, line2: a.line2?.trim() || null, city: a.city.trim(), state, zip: a.zip, updatedBy: actor.email.toLowerCase() });
  return getCopyAddress(actor, a.agentEmail);
}

export { areaOf };
