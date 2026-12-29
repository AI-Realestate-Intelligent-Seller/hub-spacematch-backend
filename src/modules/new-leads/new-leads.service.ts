// New Leads tracker (was convex/leadTrack.ts + leadTrackActions.ts). Admins + ops only.
// Lofty is READ-ONLY in this phase: the sync only reads. Left for later phases (not built here):
//   - Lofty notes for logged calls / office-line texts, Peak Presence → Lofty leads (Lofty writes)
//   - quick texts from the office line (Quo/OpenPhone)
// The Order CMA button and the auto CMA on "what's it worth" replies are in new-leads.cma.ts.
import { desc, eq, gt, inArray, sql } from "drizzle-orm";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { esc, hubLink, shell } from "../../integrations/email/layout.js";
import { sendMail } from "../../integrations/email/mailer.js";
import { lofty } from "../../integrations/lofty/lofty.client.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, forbidden, HttpError, notFound } from "../../utils/http-error.js";
import { newId } from "../../utils/id.js";
import { logger } from "../../utils/logger.js";
import { pushToEmail } from "../announcements/announcement.service.js";
import { deskLeads } from "../desk/desk.model.js";
import { getSetting, setSetting } from "../settings/setting.service.js";
import { trackedLeads, type HistoryItem, type TrackedLeadRow } from "./new-leads.model.js";
import { autoCma, cmaCards, orderCma as startCma } from "./new-leads.cma.js";
import { CALL_RESULTS, type Comm, isSellerSide, nextStep, wantsValue } from "./new-leads.rules.js";
import { readLofty, type SyncedLead, WINDOW_DAYS } from "./new-leads.sync.js";
import { can } from "../../shared/permissions.js";

const DAY = 864e5;
const META_KEY = "newLeads:sync";
type SyncMeta = { at: number; ok: boolean; error?: string; leads?: number };

export const canNewLeads = (u: AuthUser) => can(u, "new_leads.manage");
function staffOnly(u: AuthUser) {
  if (!canNewLeads(u)) throw forbidden("New Leads is for Michael, Cristina, Anthony and the developers only.");
}

const addHistory = (r: TrackedLeadRow, by: string, text: string): HistoryItem[] => [...r.history, { at: Date.now(), by, text }].slice(-40);
const asTrack = (r: TrackedLeadRow) => ({ createdAt: r.createdAt.getTime(), name: r.name, phone: r.phone, stage: r.stage, cannotText: r.cannotText, handled: r.handled, comms: r.comms });

async function findLead(id: string) {
  const [r] = await getOrm().select().from(trackedLeads).where(eq(trackedLeads.id, id)).limit(1);
  if (!r) throw notFound("Lead not found.");
  return r;
}

// ---------- Sync (cron every 5 min + Refresh button) ----------

/** Merges one synced lead into its stored row; returns a reply to alert on, if any. */
function merge(l: SyncedLead, old: TrackedLeadRow | undefined, now: number) {
  const hubSide = (old?.comms ?? []).filter(c => c.kind.startsWith("hub_"));
  const loftySide = l.comms ?? (old?.comms ?? []).filter(c => !c.kind.startsWith("hub_"));
  const comms = [...loftySide, ...hubSide].sort((a, b) => a.at - b.at).slice(-60);
  const lastReply = Math.max(0, ...comms.filter(c => c.kind === "text_in" || c.kind === "call_in").map(c => c.at));
  const values = {
    name: l.name,
    phone: l.phone ?? null,
    email: l.email ?? null,
    source: l.source,
    kind: l.kind,
    leadTypes: l.leadTypes,
    stage: l.stage,
    agentName: l.agentName ?? null,
    street: l.street ?? null,
    tags: l.tags,
    cannotText: l.cannotText,
    createdAt: new Date(l.createdAt),
    comms,
    textCount: l.textCount ?? old?.textCount ?? 0,
  };
  let alert: { text: string } | undefined;
  let valueAsk: string | undefined; // a seller asked what it's worth → auto CMA (instead of the plain reply alert)
  let alertedReplyAt = old?.alertedReplyAt ?? (lastReply || null); // a brand-new lead never alerts on old replies
  if (!old) {
    // Brand-new lead that already asked for a value in the last 30 min → auto CMA too.
    const ask = comms.filter(c => c.kind === "text_in" && c.at > now - 30 * 60000 && wantsValue(c.text)).pop();
    if (ask && isSellerSide(l)) valueAsk = ask.text ?? "";
  } else if (lastReply > (old.alertedReplyAt ?? 0)) {
    const ask = comms.filter(c => c.kind === "text_in" && c.at > (old.alertedReplyAt ?? 0) && wantsValue(c.text)).pop();
    const step = nextStep({ ...values, createdAt: l.createdAt, handled: old.handled }, now);
    if (ask && !old.cmaRequestId && !old.cmaAuto && old.handled !== "not_lead" && isSellerSide(l)) valueAsk = ask.text ?? "";
    else if (step.id === "replied") alert = { text: comms.filter(c => c.kind === "text_in").pop()?.text ?? "(call)" };
    alertedReplyAt = lastReply;
  }
  return { values: { ...values, alertedReplyAt }, alert, valueAsk };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

async function storeSync(leads: SyncedLead[], now: number) {
  const db = getOrm();
  const ids = leads.map(l => l.loftyLeadId);
  const existing = ids.length ? await db.select().from(trackedLeads).where(inArray(trackedLeads.loftyLeadId, ids)) : [];
  const byLofty = new Map(existing.map(r => [r.loftyLeadId, r]));
  const alerts: { id: string; name: string; text: string; source: string }[] = [];
  const valueAsks: { id: string; name: string; text: string; source: string }[] = [];
  let written = 0;
  for (const l of leads) {
    const old = byLofty.get(l.loftyLeadId);
    const { values, alert, valueAsk } = merge(l, old, now);
    if (!old) {
      const id = newId();
      await db.insert(trackedLeads).values({ id, loftyLeadId: l.loftyLeadId, history: [], ...values, updatedAt: new Date(now) });
      if (valueAsk !== undefined) valueAsks.push({ id, name: l.name, text: valueAsk, source: l.source });
      written++;
      continue;
    }
    if (valueAsk !== undefined) valueAsks.push({ id: old.id, name: l.name, text: valueAsk, source: l.source });
    if (alert) alerts.push({ id: old.id, name: l.name, text: alert.text, source: l.source });
    const changed = (Object.keys(values) as (keyof typeof values)[]).some(k => !same(values[k], old[k]));
    if (changed) {
      await db.update(trackedLeads).set({ ...values, updatedAt: new Date(now) }).where(eq(trackedLeads.id, old.id));
      written++;
    }
  }
  return { alerts, valueAsks, written };
}

async function replyAlert(a: { id: string; name: string; text: string; source: string }) {
  const path = `/new-leads?open=${encodeURIComponent(a.id)}`;
  const url = hubLink(path);
  const html = shell(
    `${a.name} replied`,
    `<p style="margin:0 0 14px;font-size:15px">"${esc(a.text.slice(0, 300))}"</p><p style="margin:0 0 14px">Source: ${esc(a.source)}. Anna (Lofty's AI) may answer, but a person should call now.</p>`,
    { href: url, label: "Open in New Leads" },
  );
  for (const to of config.newLeads.alertEmails) {
    await sendMail({ to, subject: `💬 ${a.name} replied: "${a.text.slice(0, 60)}"`, text: `${a.name} replied: "${a.text.slice(0, 300)}"\n${url}`, html, tag: "new-leads.reply" }).catch(e =>
      logger.warn("new-leads: alert mail failed", { error: String(e) }),
    );
    await pushToEmail(to, { title: `${a.name} replied`, body: `"${a.text.slice(0, 120)}" · call now`, url: path }, "leads").catch(() => null);
  }
}

export async function sync() {
  if (!config.lofty.isConfigured) return { skipped: "LOFTY_API_KEY is not set" };
  const now = Date.now();
  try {
    const prevRows = await getOrm()
      .select({ loftyLeadId: trackedLeads.loftyLeadId, textCount: trackedLeads.textCount })
      .from(trackedLeads)
      .where(gt(trackedLeads.createdAt, new Date(now - 30 * DAY)));
    const { leads, fetched } = await readLofty(path => lofty(path), new Map(prevRows.map(p => [p.loftyLeadId, p.textCount])), now);
    const { alerts, valueAsks, written } = await storeSync(leads, now);
    await setSetting(META_KEY, { at: now, ok: true, leads: leads.length } satisfies SyncMeta, "new-leads-sync");
    // With auto CMA off, a value ask is just a reply: alert on it like any other.
    const plain = config.newLeads.autoCma ? alerts : [...alerts, ...valueAsks];
    if (config.newLeads.alerts) for (const a of plain) await replyAlert(a);
    if (config.newLeads.autoCma) {
      for (const v of valueAsks) await autoCma(v.id, v.text).catch(e => logger.warn("new-leads: auto CMA failed", { error: String(e).slice(0, 200) }));
    }
    return { leads: leads.length, written, fetched, alerts: plain.length, valueAsks: valueAsks.length, alertsSent: config.newLeads.alerts };
  } catch (e) {
    const error = String((e as Error).message ?? e).slice(0, 300);
    logger.warn("new-leads: sync failed", { error });
    await setSetting(META_KEY, { at: now, ok: false, error, leads: 0 } satisfies SyncMeta, "new-leads-sync");
    return { leads: 0, error };
  }
}

/** "Refresh" button: sync now unless one ran in the last minute. */
export async function syncNow(actor: AuthUser): Promise<{ ran: boolean; error?: string }> {
  staffOnly(actor);
  if (!config.lofty.isConfigured) return { ran: false, error: "Lofty isn't connected to this Hub yet." };
  const last = await getSetting<SyncMeta | null>(META_KEY, null);
  if (last && Date.now() - last.at < 60_000) return { ran: false };
  const r = await sync();
  return { ran: true, ...("error" in r && r.error ? { error: r.error.slice(0, 200) } : {}) };
}

// ---------- Page ----------

/** Lead Desk rows already made from these Lofty leads (lofty id → desk id). */
async function deskIdsFor(loftyIds: string[]) {
  if (!loftyIds.length) return new Map<string, string>();
  const rows = await getOrm()
    .select({ id: deskLeads.id, loftyLeadId: sql<string>`${deskLeads.data}->>'loftyLeadId'` })
    .from(deskLeads)
    .where(inArray(sql`${deskLeads.data}->>'loftyLeadId'`, loftyIds));
  return new Map(rows.map(r => [r.loftyLeadId, r.id]));
}

export async function board(actor: AuthUser) {
  staffOnly(actor);
  const rows = await getOrm()
    .select()
    .from(trackedLeads)
    .where(gt(trackedLeads.createdAt, new Date(Date.now() - WINDOW_DAYS * DAY)))
    .orderBy(desc(trackedLeads.createdAt))
    .limit(400);
  const [sync, desk, cmas] = await Promise.all([
    getSetting<SyncMeta | null>(META_KEY, null),
    deskIdsFor(rows.map(r => r.loftyLeadId)),
    cmaCards(rows.flatMap(r => r.cmaRequestId ?? [])),
  ]);
  const now = Date.now();
  return {
    me: { name: actor.name, isAdmin: actor.role === "admin" },
    sync: sync ?? (config.lofty.isConfigured ? null : { at: 0, ok: false, error: "Lofty isn't connected to this Hub yet." }),
    rows: rows.map(r => ({ ...r, deskId: desk.get(r.loftyLeadId) ?? null, cma: (r.cmaRequestId && cmas.get(r.cmaRequestId)) || null, nextStep: nextStep(asTrack(r), now) })),
  };
}

/** Home tile: how many new leads need a person right now (null = not for this user). */
export async function homeCount(actor: AuthUser) {
  if (!canNewLeads(actor)) return null;
  const now = Date.now();
  const rows = await getOrm().select().from(trackedLeads).where(gt(trackedLeads.createdAt, new Date(now - 7 * DAY)));
  const steps = rows.map(r => nextStep(asTrack(r), now));
  return {
    today: rows.filter(r => r.createdAt.getTime() > now - DAY).length,
    urgent: steps.filter(s => s.tone === "red").length,
    todo: steps.filter(s => s.tone === "amber").length,
  };
}

/** Home "Needs you now" (staff): new leads from the last 7 days whose next step is red (they replied,
 *  nobody texted, a text bounced). Newest first, 5 shown; `more` = how many others are red. */
export async function needsNow(actor: AuthUser) {
  if (!canNewLeads(actor)) return null;
  const now = Date.now();
  const rows = await getOrm().select().from(trackedLeads).where(gt(trackedLeads.createdAt, new Date(now - 7 * DAY))).orderBy(desc(trackedLeads.createdAt));
  const red = rows.map(r => ({ r, step: nextStep(asTrack(r), now) })).filter(x => x.step.tone === "red");
  return {
    items: red.slice(0, 5).map(({ r, step }) => ({
      id: r.id,
      name: r.name,
      phone: r.phone,
      source: r.source,
      agentName: r.agentName,
      step: step.title,
      createdAt: r.createdAt.getTime(),
    })),
    more: Math.max(0, red.length - 5),
  };
}

/** Logs a call made from a cell phone. Hub only for now (the Lofty note comes with the write phase). */
export async function logCall(actor: AuthUser, id: string, result: string, note?: string) {
  staffOnly(actor);
  if (!(CALL_RESULTS as readonly string[]).includes(result)) throw badRequest("Pick a call result.");
  const r = await findLead(id);
  const clean = (note ?? "").trim().slice(0, 1000);
  const comm: Comm = { at: Date.now(), kind: "hub_call", status: result, by: actor.name, ...(clean ? { text: clean } : {}) };
  await getOrm()
    .update(trackedLeads)
    .set({ comms: [...r.comms, comm], history: addHistory(r, actor.name, `Logged a call: ${result}${clean ? `: ${clean}` : ""}`), updatedAt: new Date() })
    .where(eq(trackedLeads.id, id));
  return { ok: true };
}

export async function setHandled(actor: AuthUser, id: string, handled: "done" | "not_lead" | "") {
  staffOnly(actor);
  const r = await findLead(id);
  await getOrm()
    .update(trackedLeads)
    .set({
      handled: handled || null,
      handledBy: handled ? actor.name : null,
      history: addHistory(r, actor.name, handled === "done" ? "Marked handled" : handled === "not_lead" ? "Marked not a real lead" : "Reopened"),
      updatedAt: new Date(),
    })
    .where(eq(trackedLeads.id, id));
  return { ok: true };
}

/** Puts the lead on the Lead Desk ("To vet") to book an agent; returns the desk id (existing one if already sent). */
export async function toDesk(actor: AuthUser, id: string): Promise<{ id: string }> {
  staffOnly(actor);
  const r = await findLead(id);
  const existing = (await deskIdsFor([r.loftyLeadId])).get(r.loftyLeadId);
  if (existing) return { id: existing };
  const t = r.leadTypes;
  const leadType = t.includes(1) || t.includes(8) ? (t.includes(2) ? "both" : "seller") : t.includes(5) ? "renter" : "buyer";
  const deskId = newId();
  await getOrm().insert(deskLeads).values({
    id: deskId,
    stage: "to_vet",
    createdBy: actor.email,
    data: {
      source: r.source.slice(0, 80),
      leadType,
      name: r.name,
      ...(r.phone ? { phone: r.phone } : {}),
      ...(r.email ? { email: r.email } : {}),
      details: r.street ? { address: r.street } : {},
      loftyLeadId: r.loftyLeadId,
      history: [{ at: Date.now(), by: actor.name, text: "Sent from New Leads" }],
    },
  });
  await getOrm()
    .update(trackedLeads)
    .set({ history: addHistory(r, actor.name, "Sent to the Lead Desk to book an agent"), updatedAt: new Date() })
    .where(eq(trackedLeads.id, id));
  return { id: deskId };
}

/** Order CMA button (staff). */
export async function orderCma(actor: AuthUser, id: string) {
  staffOnly(actor);
  return startCma(actor, id);
}

/** Not built in this phase: answered clearly instead of failing silently. */
export function notYet(_what: "text"): never {
  throw new HttpError(501, "not_available", "Texts from the office line aren't connected on the new Hub yet. Call instead, or text from Lofty.");
}

// ---------- Inbox ----------
// Lofty leads also show in the Hub Inbox next to form responses (staff only, same as this page).
// Read from tracked_leads, which the sync above refreshes from Lofty every 5 minutes.

export const LOFTY_INBOX_PREFIX = "lofty:";
const HUMAN_TOUCH = new Set(["text_out", "call_out", "call_in", "hub_call", "hub_text"]);
const inboxStatus = (r: TrackedLeadRow): "new" | "contacted" | "done" =>
  r.handled ? "done" : r.comms.some(c => HUMAN_TOUCH.has(c.kind)) ? "contacted" : "new";

function inboxView(r: TrackedLeadRow, now: number) {
  const step = nextStep(asTrack(r), now);
  const last = [...r.comms].reverse().find(c => c.kind === "text_in" && c.text);
  const answers: Record<string, string> = {};
  const put = (k: string, v?: string | null) => { if (v) answers[k] = v; };
  put("Next step", step.title);
  put("Source", r.source);
  put("Lofty stage", r.stage);
  put("Lofty owner", r.agentName);
  put("Address", r.street);
  put("Phone", r.phone);
  put("Email", r.email);
  put("Last reply", last?.text);
  put("Tags", r.tags.join(", "));
  put("Handled", r.handled ? `${r.handled === "not_lead" ? "Not a real lead" : "Done"}${r.handledBy ? ` (${r.handledBy})` : ""}` : null);
  return {
    _id: `${LOFTY_INBOX_PREFIX}${r.id}`,
    _creationTime: r.createdAt.getTime(),
    formId: "lofty",
    formTitle: `Lofty lead · ${r.source}`,
    listingId: null,
    agentEmail: null,
    agentName: r.agentName,
    contactName: r.name,
    contactEmail: r.email,
    contactPhone: r.phone,
    propertyAddress: r.street,
    answers,
    isLead: true,
    status: inboxStatus(r),
    notes: null,
    lofty: { id: r.id, handled: r.handled, tone: step.tone },
  };
}
export type LoftyInboxRow = ReturnType<typeof inboxView>;

/** Lofty leads of the last 14 days for the Inbox; [] for agents. mine = owned in Lofty by this user. */
export async function inboxRows(actor: AuthUser, mine: boolean): Promise<LoftyInboxRow[]> {
  if (!canNewLeads(actor)) return [];
  const rows = await getOrm()
    .select()
    .from(trackedLeads)
    .where(gt(trackedLeads.createdAt, new Date(Date.now() - WINDOW_DAYS * DAY)))
    .orderBy(desc(trackedLeads.createdAt))
    .limit(400);
  const now = Date.now();
  const me = actor.name.trim().toLowerCase();
  return rows.filter(r => !mine || (r.agentName ?? "").trim().toLowerCase() === me).map(r => inboxView(r, now));
}

/** One Lofty lead for the Inbox (?open=lofty:<id>); null if not visible. */
export async function inboxRow(actor: AuthUser, inboxId: string): Promise<LoftyInboxRow | null> {
  if (!canNewLeads(actor) || !inboxId.startsWith(LOFTY_INBOX_PREFIX)) return null;
  const [r] = await getOrm().select().from(trackedLeads).where(eq(trackedLeads.id, inboxId.slice(LOFTY_INBOX_PREFIX.length))).limit(1);
  return r ? inboxView(r, Date.now()) : null;
}
