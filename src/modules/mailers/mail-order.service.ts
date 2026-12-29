// "Mail it for me" (Michael 2026-11-02: "make this a done for you system"). The agent orders ZIPs + list size once;
// everything else happens here, in the worker:
//   list built (seller-list.build) → startFirstDrop: one campaign per suggested card, one QR code per home
//   → mail.proof: a free Lob TEST render of each card → afterProof: drop "ready", ONE Zelle (list + cards × $1.16)
//   → agent taps "I sent it" → staff tap Received (or Waive / "Mail it now") → startDrop → mail.send in batches
//   An agent with their own Lob account (lob-connections): their keys, Lob bills them, the Hub charges only the list, and
//   only they start the mailing ("Mail it now").
//   → afterSend: one email for the drop; a series builds the next card for the same homes 4 weeks later (3 drops).
// Was convex/mailOrders.ts + lob.ts + lobSend.ts.
import { config } from "../../config/index.js";
import { createPostcard, type LobResult } from "../../integrations/lob/lob.client.js";
import { signedDownloadUrl } from "../../integrations/storage/storage.client.js";
import { logger } from "../../utils/logger.js";
import { wakeWorker } from "../cma-builder/worker-wake.js";
import { enqueue } from "../jobs/job.service.js";
import { lobFor, ownLob } from "../lob-connections/lob-connection.service.js";
import type { ListedHome } from "../seller-lists/seller-list.rank.js";
import type { MailDrop, OrderMail, SellerListOrder } from "../seller-lists/seller-list.model.js";
import * as orders from "../seller-lists/seller-list.repository.js";
import { findActiveUserByEmail } from "../users/user.service.js";
import { CARD_PRICE, notifyDrop, shortTitle } from "./mail-order.mail.js";
import type { MailCampaign, MailHousehold } from "./mailer.model.js";
import * as repo from "./mailer.repository.js";

export const JOB_BUILD_DROP = "mail.buildDrop";
export const JOB_PROOF = "mail.proof";
export const JOB_SEND = "mail.send";
export const SERIES_DROPS = 3;
export const SERIES_GAP_DAYS = 28;
export const MAIL_TOPS = [200, 400, 800]; // homes per ZIP allowed for done-for-you
export const LOB_FREE_MONTHLY = 500; // Lob Developer plan
export { CARD_PRICE };

// Suggested order for a farm (frontend mailerBuilder SEQUENCE); "spring" only December–February.
const SEQUENCE = ["value", "staging", "market", "launch", "netsheet", "team", "buyers", "spring"];
const BATCH = 24; // cards per send job (each job stays short; the next batch is a new job)
const PARALLEL = 4;

const cents = (n: number) => Math.round(n * 100) / 100;
export const cardsAmount = (cards: number) => cents(cards * CARD_PRICE);
const nowIso = () => new Date().toISOString();
const titleCase = (s: string) => s.toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase()).trim();
const clip = (s: string, n: number) => s.replace(/\s+/g, " ").trim().slice(0, n);
/** Orders placed by a payment confirmer for themselves don't pay (they tap "Mail it now"). */
export const isOwnOrder = (o: Pick<SellerListOrder, "agentEmail">) => config.reelStudio.confirmers.includes(o.agentEmail.toLowerCase());

export function nextDesign(d: string, at: Date): string {
  const month = Number(at.toLocaleDateString("en-US", { timeZone: "America/Chicago", month: "numeric" }));
  const winter = [12, 1, 2].includes(month);
  let i = SEQUENCE.indexOf(d);
  for (let k = 0; k < SEQUENCE.length; k++) {
    i = (i + 1) % SEQUENCE.length;
    if (SEQUENCE[i] === "spring" && !winter) continue;
    return SEQUENCE[i]!;
  }
  return "value";
}

const withDrop = (o: SellerListOrder, n: number, patch: Partial<MailDrop>): OrderMail => ({
  ...o.mail!,
  drops: o.mail!.drops.map(d => (d.n === n ? { ...d, ...patch } : d)),
});

const areaOf = (o: SellerListOrder) =>
  o.buildings?.length ? (o.buildings.length === 1 ? o.buildings[0]!.address : `${o.buildings.length} buildings`) : `ZIP ${o.zips.join(", ")}`;

async function agentFor(email: string, fallbackName: string) {
  const u = await findActiveUserByEmail(email).catch(() => undefined);
  return { name: u?.name ?? fallbackName, email, phone: u?.phone ?? "(773) 985-7153" };
}

const toAddress = (h: MailHousehold) => ({ name: h.nameLine || "Current Homeowner", line1: h.mailAddr, city: h.mailCity, state: h.mailState, zip: h.mailZip });

/** A ranked list home → a mailing home (name, mailing address, the street shown on the card). */
export function homeFromListed(h: Pick<ListedHome, "ownerName" | "mailAddress" | "mailCity" | "mailState" | "mailZip" | "propAddress" | "propCity" | "propZip">): repo.HomeInput {
  const name = clip(titleCase(h.ownerName), 80) || "Current Homeowner";
  return {
    nameLine: name,
    who: name === "Current Homeowner" ? "the homeowner" : name,
    mailAddr: clip(titleCase(h.mailAddress), 120),
    mailCity: clip(titleCase(h.mailCity || h.propCity), 60),
    mailState: (h.mailState || "IL").slice(0, 2).toUpperCase(),
    mailZip: (h.mailZip || h.propZip).slice(0, 10),
    propAddr: clip(`${titleCase(h.propAddress)}, ${titleCase(h.propCity)}, IL ${h.propZip}`, 160),
    propShort: clip(titleCase(h.propAddress), 80),
  };
}

// ---------- Building a drop ----------

/** Drop 1, right after the list is built: one campaign per suggested design. */
export async function startFirstDrop(orderId: string, homes: ListedHome[]) {
  const o = await orders.findById(orderId);
  if (!o?.mail) return;
  const groups = new Map<string, repo.HomeInput[]>();
  for (const h of homes) groups.set(h.design, [...(groups.get(h.design) ?? []), homeFromListed(h)]);
  try {
    await buildFromGroups(o, 1, groups);
  } catch (e) {
    // The list is delivered either way; the drop shows the problem and staff can retry it.
    await failDrop(orderId, 1, `Couldn't build the cards: ${String((e as Error).message ?? e).slice(0, 250)}`);
  }
}

async function buildFromGroups(o: SellerListOrder, n: number, groups: Map<string, repo.HomeInput[]>) {
  const total = [...groups.values()].reduce((s, h) => s + h.length, 0);
  if (!total) return failDrop(o.id, n, n === 1 ? "No mailable homes came back on this list." : "Every home already replied or was refused by Lob.");
  const account = (await ownLob(o.agentEmail)) ? ("own" as const) : undefined;
  const price = (n: number) => (account ? 0 : cardsAmount(n));
  const ids: string[] = [];
  for (const [design, homes] of groups) {
    if (!homes.length) continue;
    const c = await repo.insertCampaign({
      orderId: o.id,
      drop: n,
      name: clip(`${areaOf(o)} · card ${n} · ${shortTitle(design)}`, 80),
      design,
      agentEmail: o.agentEmail,
      agentName: o.agentName,
      createdByEmail: o.orderedByEmail,
    });
    await repo.addHomes(c.id, homes);
    ids.push(c.id);
  }
  // +1 card per design = the agent's own copy, billed like any other card (Michael 2026-11-12).
  const copy = (await repo.getCopyAddress(o.agentEmail)) ? 1 : 0;
  const cs = await repo.getCampaigns(ids);
  let cards = 0;
  for (const c of cs) {
    cards += c.households + copy;
    await repo.updateCampaign(c.id, { lobStatus: "proofing", lobError: null, lobAccount: account ?? null, lobAmount: price(c.households + copy) });
  }
  const cardAmount = price(cards);
  await orders.lockedUpdate(o.id, cur => {
    const d = cur.mail?.drops.find(x => x.n === n);
    if (!d) return { result: null };
    return { patch: { mail: withDrop(cur, n, { status: "proofing", campaignIds: ids, cards, copies: copy * cs.length, account, cardAmount, amount: cents(d.listAmount + cardAmount), error: undefined }) }, result: null };
  });
  for (const c of cs) await enqueue(JOB_PROOF, { campaignId: c.id });
  await wakeWorker("mail proofs");
}

async function failDrop(orderId: string, n: number, error: string) {
  const o = await orders.lockedUpdate(orderId, cur => (cur.mail ? { patch: { mail: withDrop(cur, n, { status: "failed", error }) }, result: true } : { result: false }));
  if (!o) return;
  const fresh = await orders.findById(orderId);
  const d = fresh?.mail?.drops.find(x => x.n === n);
  if (fresh && d) await notifyDrop(fresh, d, await repo.getCampaigns(d.campaignIds), "failed", isOwnOrder(fresh));
}

/** Rebuilds drop 1's homes from the list file (a retry after the build itself failed). */
async function homesFromList(o: SellerListOrder): Promise<Map<string, repo.HomeInput[]>> {
  const f = o.files.find(x => x.kind === "details");
  if (!f) throw new Error("The list file is missing.");
  const text = await (await fetch(await signedDownloadUrl(f.key, 300))).text();
  const rows = parseCsv(text);
  const head = rows.shift() ?? [];
  const col = (name: string) => head.indexOf(name);
  const groups = new Map<string, repo.HomeInput[]>();
  for (const r of rows) {
    const get = (name: string) => r[col(name)] ?? "";
    const design = get("Suggested postcard") || "value";
    const home = homeFromListed({
      ownerName: get("Owner"),
      mailAddress: get("Mailing address"),
      mailCity: get("Mailing city"),
      mailState: get("Mailing state"),
      mailZip: get("Mailing ZIP"),
      propAddress: get("Property address"),
      propCity: get("City"),
      propZip: get("ZIP"),
    });
    groups.set(design, [...(groups.get(design) ?? []), home]);
  }
  return groups;
}

function parseCsv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else q = false;
      } else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      if (row.some(c => c.trim())) out.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some(c => c.trim())) out.push(row);
  return out;
}

/** Job "mail.buildDrop": drop n of a series (same homes, next design), or a rebuild of drop 1. */
export async function runBuildDrop(orderId: string, n: number) {
  const claimed = await orders.lockedUpdate(orderId, o => {
    const d = o.mail?.drops.find(x => x.n === n);
    if (!o.mail || !d || o.status === "cancelled") return { result: false };
    if (d.status === "scheduled" && o.mail.stopped) return { patch: { mail: withDrop(o, n, { status: "stopped" }) }, result: false };
    if (!["scheduled", "building"].includes(d.status) || d.campaignIds.length) return { result: false };
    return { patch: { mail: withDrop(o, n, { status: "building" }) }, result: true };
  });
  if (!claimed) return;
  const o = (await orders.findById(orderId))!;
  try {
    let groups: Map<string, repo.HomeInput[]>;
    if (n === 1) groups = await homesFromList(o);
    else {
      groups = new Map();
      const prev = o.mail!.drops.find(x => x.n === n - 1);
      const at = new Date();
      for (const c of await repo.getCampaigns(prev?.campaignIds ?? [])) {
        // Skip homes Lob refused and homes that already replied (the agent works those directly).
        const homes = (await repo.homesOf(c.id)).filter(h => !h.leadAt && !(h.lobError && !h.lobId));
        const d = nextDesign(c.design, at);
        groups.set(d, [
          ...(groups.get(d) ?? []),
          ...homes.map(h => ({ nameLine: h.nameLine, who: h.who, mailAddr: h.mailAddr, mailCity: h.mailCity, mailState: h.mailState, mailZip: h.mailZip, propAddr: h.propAddr, propShort: h.propShort })),
        ]);
      }
    }
    await buildFromGroups(o, n, groups);
  } catch (e) {
    await failDrop(orderId, n, String((e as Error).message ?? e).slice(0, 300));
  }
}

// ---------- Proofs ----------

/** Job "mail.proof": a free Lob test render of one card design (the first home Lob accepts). */
export async function runProof(campaignId: string) {
  const c = await repo.getCampaign(campaignId);
  if (!c || c.lobStatus !== "proofing") return;
  const { key, missing } = await lobFor(c, "proof");
  let patch: Partial<MailCampaign>;
  if (!key) patch = { lobStatus: null, lobError: missing };
  else {
    try {
      const { buildCard } = await import("./mailer.cards.js");
      const agent = await agentFor(c.agentEmail, c.agentName);
      const pending = await repo.pendingHomes(c.id, 6);
      const first = await repo.firstHome(c.id);
      const homes = pending.rows.length ? pending.rows : first ? [first] : [];
      let r: LobResult = { error: "Lob didn't return a proof." };
      for (const h of homes) {
        const { front, back } = await buildCard({ design: c.design, agent, home: h });
        r = await createPostcard(
          key,
          { to: toAddress(h), fromName: `${agent.name}, SpaceMatch`, front, back, description: `${c.name} · proof`, metadata: { code: h.code, campaign: c.id, kind: "proof" } },
          `proof-${c.id}-${h.code}-${Date.now()}`,
        );
        if (r.id || r.fatal) break;
      }
      patch = r.id ? { lobStatus: "proof", lobProofUrl: r.url ?? null, lobProofThumbs: r.thumbs ?? [], lobError: null } : { lobStatus: null, lobError: r.error ?? "Lob didn't return a proof." };
    } catch (e) {
      patch = { lobStatus: null, lobError: `Couldn't build the proof: ${String((e as Error).message ?? e).slice(0, 200)}` };
    }
  }
  await repo.updateCampaign(c.id, patch);
  if (c.orderId) await afterProof(c.orderId);
}

/** When every card of the drop has its proof: the drop is ready to pay (one Zelle for the whole drop). */
export async function afterProof(orderId: string) {
  const o0 = await orders.findById(orderId);
  const d0 = o0?.mail?.drops.find(x => x.status === "proofing");
  if (!o0 || !d0) return;
  const cs = await repo.getCampaigns(d0.campaignIds);
  if (cs.some(c => c.lobStatus === "proofing")) return;
  const failed = cs.find(c => c.lobStatus !== "proof");
  const at = nowIso();
  const kind = await orders.lockedUpdate(orderId, o => {
    const d = o.mail?.drops.find(x => x.n === d0.n && x.status === "proofing");
    if (!d) return { result: null }; // another proof job already moved it on
    if (failed) return { patch: { mail: withDrop(o, d.n, { status: "failed", error: failed.lobError ?? "Lob couldn't make a proof." }) }, result: "failed" as const };
    return {
      patch: { mail: withDrop(o, d.n, { status: "ready", readyAt: at }), ...(d.amount > 0 ? { payment: { code: d.code, amount: d.amount, status: "awaiting" as const, createdAt: at } } : {}) },
      result: "ready" as const,
    };
  });
  if (!kind) return;
  const o = (await orders.findById(orderId))!;
  const d = o.mail!.drops.find(x => x.n === d0.n)!;
  await notifyDrop(o, d, await repo.getCampaigns(d.campaignIds), kind, isOwnOrder(o));
}

// ---------- Mailing ----------

/** Payment confirmed or waived: Lob mails every card of the ready drop. Returns false when nothing was waiting, or when
 *  the cards go out on the agent's own Lob account: then the agent starts them (`byAgent`), not a payment. */
export async function startDrop(orderId: string, payment: "paid" | "waived", by: string, byAgent = false): Promise<boolean> {
  const at = nowIso();
  const d = await orders.lockedUpdate(orderId, o => {
    const drop = o.mail?.drops.find(x => (x.status === "ready" || x.status === "failed") && x.campaignIds.length);
    if (!drop || (drop.account === "own" && !byAgent)) return { result: null };
    return { patch: { mail: withDrop(o, drop.n, { status: "mailing", approvedAt: at, payment: drop.payment ?? payment, error: undefined }) }, result: drop };
  });
  if (!d) return false;
  let started = 0;
  for (const c of await repo.getCampaigns(d.campaignIds)) {
    const { mode } = await lobFor(c, "send");
    if (c.lobStatus === "sending" || c.lobStatus === "sent") continue;
    if (c.lobStatus === "failed") await repo.clearRefused(c.id);
    const run = c.lobRun + 1;
    await repo.updateCampaign(c.id, { lobStatus: "sending", lobApprovedAt: new Date(), lobApprovedBy: by, lobMode: mode, lobRun: run, lobError: null, lobFailed: 0, copyError: null });
    await enqueue(JOB_SEND, { campaignId: c.id, run });
    started++;
  }
  if (started) await wakeWorker("mail send");
  else await afterSend(orderId); // every card was already with Lob
  return true;
}

/** Job "mail.send": up to BATCH cards to Lob, then the next batch as a new job; finally the agent's copy. */
export async function runSend(campaignId: string, run: number) {
  const c = await repo.getCampaign(campaignId);
  if (!c || c.lobStatus !== "sending" || c.lobRun !== run) return;
  const { key, mode, missing } = await lobFor(c, "send");
  if (!key) return finishCampaign(c.id, run, missing);
  if (c.lobAccount === "own" && mode !== c.lobMode) return finishCampaign(c.id, run, "The agent's Lob keys changed while the cards were going out. Check them in Settings, then retry.");
  const { buildCard, agentSlug } = await import("./mailer.cards.js");
  const agent = await agentFor(c.agentEmail, c.agentName);
  const { rows } = await repo.pendingHomes(c.id, BATCH);
  if (!rows.length) {
    // Every home is done: one more card to the agent (Michael 2026-11-12), unless no home went out.
    const to = await repo.getCopyAddress(c.agentEmail);
    const sample = await repo.firstHome(c.id, true);
    if (c.lobSent > 0 && !c.copyLobId && !c.copyError && to && sample) {
      const line = `${to.line1}${to.line2 ? ` ${to.line2}` : ""}, ${to.city}, ${to.state} ${to.zip}`;
      try {
        const { front, back } = await buildCard({ design: c.design, agent, home: { ...sample, code: "SAMPLE" }, qrQuery: `?d=${c.design}&a=${agentSlug(agent.name)}` });
        const r = await createPostcard(
          key,
          { to: { name: to.name, line1: to.line1, line2: to.line2 ?? undefined, city: to.city, state: to.state, zip: to.zip }, fromName: `${agent.name}, SpaceMatch`, front, back, description: `${c.name} · agent copy`, metadata: { code: "AGENT-COPY", campaign: c.id } },
          `${c.id}-copy-${run}`,
        );
        await repo.updateCampaign(c.id, r.id ? { copyLobId: r.id, copyTo: line, copyError: null } : { copyTo: line, copyError: (r.error ?? "Lob refused the copy").slice(0, 300) });
      } catch (e) {
        await repo.updateCampaign(c.id, { copyTo: line, copyError: `Couldn't build the copy: ${String(e).slice(0, 160)}` });
      }
    }
    return finishCampaign(c.id, run);
  }
  let fatal: string | undefined;
  let sent = 0;
  let failed = 0;
  let expected = c.lobExpected;
  const queue = [...rows];
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      while (queue.length && !fatal) {
        const h = queue.shift()!;
        try {
          const { front, back } = await buildCard({ design: c.design, agent, home: h });
          const r = await createPostcard(
            key,
            { to: toAddress(h), fromName: `${agent.name}, SpaceMatch`, front, back, description: `${c.name} · ${h.code}`, metadata: { code: h.code, campaign: c.id } },
            `${c.id}-${h.code}-${run}`,
          );
          if (r.fatal) {
            fatal = r.error;
            return;
          }
          await repo.setHomeResult(h.id, r.id ? { lobId: r.id } : { error: r.error });
          if (r.id) {
            sent++;
            if (r.expected && (!expected || r.expected > expected)) expected = r.expected;
          } else failed++;
        } catch (e) {
          await repo.setHomeResult(h.id, { error: `Couldn't build this card: ${String(e).slice(0, 160)}` });
          failed++;
        }
      }
    }),
  );
  await repo.updateCampaign(c.id, { lobSent: c.lobSent + sent, lobFailed: c.lobFailed + failed, lobExpected: expected });
  if (fatal) return finishCampaign(c.id, run, fatal);
  await enqueue(JOB_SEND, { campaignId: c.id, run }); // the next batch
}

async function finishCampaign(campaignId: string, run: number, error?: string) {
  const c = await repo.getCampaign(campaignId);
  if (!c || c.lobRun !== run || c.lobStatus !== "sending") return;
  if (error || c.lobSent === 0) await repo.updateCampaign(c.id, { lobStatus: "failed", lobError: error ?? "Lob didn't accept any cards. Check the addresses in the list." });
  else await repo.updateCampaign(c.id, { lobStatus: "sent", lobError: null });
  if (c.orderId) await afterSend(c.orderId);
}

/** When every card of the drop is done: one email; a series schedules its next card. */
export async function afterSend(orderId: string) {
  const o0 = await orders.findById(orderId);
  const d0 = o0?.mail?.drops.find(x => x.status === "mailing");
  if (!o0 || !d0) return;
  const cs = await repo.getCampaigns(d0.campaignIds);
  if (cs.some(c => c.lobStatus === "sending")) return;
  const sent = cs.reduce((s, c) => s + c.lobSent, 0);
  const refused = cs.reduce((s, c) => s + c.lobFailed, 0);
  const expected = cs.map(c => c.lobExpected).filter((x): x is string => !!x).sort().pop();
  const failed = cs.find(c => c.lobStatus === "failed");
  const at = new Date();
  const r = await orders.lockedUpdate<{ kind: "failed" | "mailed"; scheduleAt?: Date } | null>(orderId, o => {
    const d = o.mail?.drops.find(x => x.n === d0.n && x.status === "mailing");
    if (!d || !o.mail) return { result: null };
    if (failed) return { patch: { mail: withDrop(o, d.n, { status: "failed", sent, refused, expected, error: failed.lobError ?? "Lob stopped the mailing." }) }, result: { kind: "failed" as const } };
    let mail = withDrop(o, d.n, { status: "mailed", mailedAt: at.toISOString(), sent, refused, expected, error: undefined });
    let scheduleAt: Date | undefined;
    if (o.mail.mode === "series" && !o.mail.stopped && d.n < SERIES_DROPS && !o.mail.drops.some(x => x.n === d.n + 1)) {
      scheduleAt = new Date(at.getTime() + SERIES_GAP_DAYS * 864e5);
      const next: MailDrop = { n: d.n + 1, status: "scheduled", code: `${o.code}-${d.n + 1}`, campaignIds: [], cards: 0, copies: 0, listAmount: 0, cardAmount: 0, amount: 0, scheduledFor: scheduleAt.toISOString() };
      mail = { ...mail, drops: [...mail.drops, next] };
    }
    return { patch: { mail }, result: { kind: "mailed" as const, scheduleAt } };
  });
  if (!r) return;
  if (r.kind === "mailed" && r.scheduleAt) await enqueue(JOB_BUILD_DROP, { orderId, n: d0.n + 1 }, r.scheduleAt);
  const o = (await orders.findById(orderId))!;
  const d = o.mail!.drops.find(x => x.n === d0.n)!;
  logger.info("mail drop done", { orderId, n: d.n, kind: r.kind, sent, refused });
  await notifyDrop(o, d, await repo.getCampaigns(d.campaignIds), r.kind, isOwnOrder(o));
}

// ---------- What the order card shows, and the agent / staff actions ----------

export async function forOrder(o: SellerListOrder) {
  if (!o.mail) return null;
  const drops = await Promise.all(
    o.mail.drops.map(async d => ({
      ...d,
      campaigns: (await repo.getCampaigns(d.campaignIds)).map(c => ({
        id: c.id,
        name: c.name,
        design: c.design,
        title: shortTitle(c.design),
        households: c.households,
        lobStatus: c.lobStatus,
        lobProofUrl: c.lobProofUrl,
        lobProofThumbs: c.lobProofThumbs ?? [],
        lobSent: c.lobSent,
        lobFailed: c.lobFailed,
        lobMode: c.lobMode,
        lobError: c.lobError,
        scannedHouseholds: c.scannedHouseholds,
        leads: c.leads,
        copyLobId: c.copyLobId,
        copyTo: c.copyTo,
        copyError: c.copyError,
      })),
    })),
  );
  // The agent's own account: is it live, or only test runs?
  const lob = drops.some(d => d.account === "own") ? await ownLob(o.agentEmail) : null;
  return { ownLob: lob, mode: o.mail.mode, stopped: !!o.mail.stopped, drops, own: isOwnOrder(o), price: CARD_PRICE, seriesDrops: SERIES_DROPS, gapDays: SERIES_GAP_DAYS };
}

/** Stop future cards of a series (and drop a later card that's still waiting for payment). */
export async function stopSeries(orderId: string) {
  return orders.lockedUpdate(orderId, o => {
    if (!o.mail) return { result: false };
    const waitingLater = o.mail.drops.find(d => d.n > 1 && d.status === "ready");
    const drops = o.mail.drops.map(d => (d.status === "scheduled" || (d.n > 1 && ["ready", "building", "proofing"].includes(d.status)) ? { ...d, status: "stopped" as const } : d));
    const dropPayment = waitingLater && o.payment?.code === waitingLater.code && o.payment.status === "awaiting";
    return { patch: { mail: { ...o.mail, stopped: true, drops }, ...(dropPayment ? { payment: null } : {}) }, result: true };
  });
}

/** Don't mail card 1 after all (before paying). The list itself is still billed unless it was the free one. */
export async function cancelMailing(orderId: string) {
  return orders.lockedUpdate(orderId, o => {
    const d = o.mail?.drops.find(x => x.n === 1);
    if (!o.mail || !d || !["building", "proofing", "ready", "failed"].includes(d.status) || o.payment?.status === "confirmed" || o.payment?.status === "sent")
      return { result: false };
    return {
      patch: {
        mail: { ...o.mail, stopped: true, drops: o.mail.drops.map(x => (x.n === 1 ? { ...x, status: "stopped" as const } : x)) },
        payment: d.listAmount > 0 ? { code: o.code, amount: d.listAmount, status: "awaiting" as const, createdAt: nowIso(), note: "Mailing cancelled: only the list is billed." } : null,
      },
      result: true,
    };
  });
}

/** "Mail it now", by the agent, on their own Lob account (Lob bills them). A list that isn't free is paid first. */
export async function mailNow(o: SellerListOrder, by: string): Promise<boolean> {
  const d = o.mail?.drops.find(x => x.status === "ready" && x.account === "own");
  if (!d) throw new Error("No cards are waiting to be mailed from your Lob account.");
  if (!settled(o, d)) throw new Error("Pay for the list first, then mail the cards.");
  return startDrop(o.id, d.amount > 0 && o.payment?.status === "confirmed" ? "paid" : "waived", by, true);
}

/** Nothing (more) to pay to the office for this drop. */
export const settled = (o: Pick<SellerListOrder, "payment">, d: Pick<MailDrop, "amount" | "code">) =>
  d.amount <= 0 || (o.payment?.code === d.code && ["confirmed", "waived"].includes(o.payment.status));

/** The list is paid (or waived), and the cards wait for the agent's own "Mail it now": tell them. */
export async function tellAgentToMail(orderId: string) {
  const o = await orders.findById(orderId);
  const d = o?.mail?.drops.find(x => x.status === "ready" && x.account === "own");
  if (o && d && settled(o, d)) await notifyDrop(o, d, await repo.getCampaigns(d.campaignIds), "ready", isOwnOrder(o));
}

/** Staff: retry a drop that stopped (a failed build, a failed proof, or Lob stopping the mailing). */
export async function retryDrop(orderId: string, by: string): Promise<string> {
  const o = await orders.findById(orderId);
  const d = o?.mail?.drops.find(x => x.status === "failed");
  if (!o || !d) throw new Error("Nothing to retry.");
  if (!d.campaignIds.length) {
    await orders.lockedUpdate(orderId, cur => ({ patch: { mail: withDrop(cur, d.n, { status: "building", error: undefined }) }, result: null }));
    await enqueue(JOB_BUILD_DROP, { orderId, n: d.n });
    await wakeWorker("mail rebuild");
    return "Rebuilding the cards";
  }
  if (!d.approvedAt) {
    // Proofs failed: make them again.
    const cs = await repo.getCampaigns(d.campaignIds);
    for (const c of cs) if (c.lobStatus !== "proof") await repo.updateCampaign(c.id, { lobStatus: "proofing", lobError: null });
    await orders.lockedUpdate(orderId, cur => ({ patch: { mail: withDrop(cur, d.n, { status: "proofing", error: undefined }) }, result: null }));
    for (const c of cs) if (c.lobStatus !== "proof") await enqueue(JOB_PROOF, { campaignId: c.id });
    if (!cs.some(c => c.lobStatus !== "proof")) await afterProof(orderId);
    await wakeWorker("mail proofs");
    return "Making the proofs again";
  }
  await startDrop(orderId, d.payment ?? "paid", by, true); // the agent agreed to it when it was first sent
  return "Mailing again";
}

/** Live cards this month vs Lob's free plan (staff see it before confirming a big drop). */
export async function lobMonth() {
  return { cards: await repo.liveCardsThisMonth(), freeMonthly: LOB_FREE_MONTHLY, mode: config.lob.mode, configured: !!config.lob.testKey };
}
