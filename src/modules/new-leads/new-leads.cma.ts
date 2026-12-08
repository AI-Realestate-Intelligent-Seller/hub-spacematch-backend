// New Leads → CMA (was convex/leadTrack.ts orderCma/createAutoCma + leadTrackActions.ts autoCma/cmaReadyAlert).
// The Order CMA button, or a seller's "what's it worth / more info" reply (NEW_LEADS_AUTO_CMA=on), reads the
// address from Lofty (GET only) and files a normal CMA request for the CMA builder. The CMA is for the team
// only, never sent to the lead (Michael 2026-11-09). When the builder marks it ready, the team is told.
import { and, eq, gte, inArray } from "drizzle-orm";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { esc, hubLink, shell } from "../../integrations/email/layout.js";
import { sendMail } from "../../integrations/email/mailer.js";
import { lofty } from "../../integrations/lofty/lofty.client.js";
import { signedDownloadUrl } from "../../integrations/storage/storage.client.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, conflict, notFound } from "../../utils/http-error.js";
import { newId } from "../../utils/id.js";
import { logger } from "../../utils/logger.js";
import { cmaRequests } from "../cma/cma.model.js";
import { notify } from "../notifications/notification.service.js";
import { findActiveUserByEmail } from "../users/user.service.js";
import { trackedLeads, type HistoryItem, type TrackedLeadRow } from "./new-leads.model.js";
import { AUTO_CMA_DAILY_CAP } from "./new-leads.rules.js";

const SUBMITTED_BY = "new-leads"; // cma_requests.submittedByEmail for every CMA started here
const addHistory = (r: TrackedLeadRow, by: string, text: string): HistoryItem[] => [...r.history, { at: Date.now(), by, text }].slice(-40);
const leadPath = (id: string) => `/new-leads?open=${encodeURIComponent(id)}`;

/** Midnight in Chicago (approx. UTC-6, as before). */
function chicagoDayStart(now = Date.now()) {
  const d = new Date(now - 6 * 3600e3);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) + 6 * 3600e3);
}

type Address = { street: string; city: string; state: string; zip: string };

/** The lead's address from Lofty (read-only), else the street the sync stored. */
async function addressFor(r: TrackedLeadRow): Promise<Address> {
  let a: Address = { street: "", city: "", state: "IL", zip: "" };
  if (/^\d+$/.test(r.loftyLeadId) && config.lofty.isConfigured) {
    try {
      const b = await lofty<Record<string, any>>(`/v1.0/leads/${r.loftyLeadId}`);
      const l = b?.lead ?? b ?? {};
      const p = ((l.leadPropertyList ?? []) as Record<string, unknown>[]).find(x => x?.streetAddress) ?? {};
      a = {
        street: String(l.streetAddress || p.streetAddress || "").trim(),
        city: String(l.city || p.city || "").trim(),
        state: String(l.state || p.state || "IL").trim(),
        zip: String(l.zipCode || p.zipCode || "").trim(),
      };
    } catch (e) {
      logger.warn("new-leads: Lofty address read failed", { error: String(e).slice(0, 200) });
    }
  }
  if (!a.street && r.street) {
    const [street, city] = r.street.split(",").map(s => s.trim());
    a = { ...a, street: street ?? "", city: a.city || city || "" };
  }
  return a;
}

type Started = { ok: true; cmaId: string } | { ok: false; reason: "exists" | "no_address" | "daily_cap" | "no_agent" };

/** Files the CMA request and links it to the lead. `by` = staff name, or "auto" for a reply. */
async function start(id: string, by: string, reply: string): Promise<{ lead: TrackedLeadRow; addr: Address; res: Started }> {
  const db = getOrm();
  const [first] = await db.select().from(trackedLeads).where(eq(trackedLeads.id, id));
  if (!first) throw notFound("Lead not found.");
  const addr = await addressFor(first); // outside the transaction: a network call
  const agent = await findActiveUserByEmail(config.newLeads.cmaAgent);
  return db.transaction(async tx => {
    const [r] = await tx.select().from(trackedLeads).where(eq(trackedLeads.id, id)).for("update");
    if (!r) throw notFound("Lead not found.");
    const done = (res: Started) => ({ lead: r, addr, res });
    if (r.cmaRequestId) return done({ ok: false, reason: "exists" });
    const mark = async (cmaAuto: string, text: string) => {
      await tx.update(trackedLeads).set({ cmaAuto, history: addHistory(r, "Hub", text), updatedAt: new Date() }).where(eq(trackedLeads.id, id));
    };
    if (!addr.street) {
      await mark("no_address", "Lofty has no address for this lead: get it on the call, then tap Order CMA");
      return done({ ok: false, reason: "no_address" });
    }
    if (by === "auto") {
      const today = await tx.select({ id: cmaRequests.id }).from(cmaRequests)
        .where(and(eq(cmaRequests.submittedByEmail, SUBMITTED_BY), gte(cmaRequests.createdAt, chicagoDayStart())));
      if (today.length >= AUTO_CMA_DAILY_CAP) {
        await mark("daily_cap", `Daily auto-CMA limit (${AUTO_CMA_DAILY_CAP}) reached: tap Order CMA or file one on /new`);
        return done({ ok: false, reason: "daily_cap" });
      }
    }
    if (!agent) return done({ ok: false, reason: "no_agent" });
    const missing = [!addr.city && "city", !addr.zip && "ZIP"].filter(Boolean).join(" and ");
    const cmaId = newId();
    await tx.insert(cmaRequests).values({
      id: cmaId,
      reportType: "sale",
      kind: "residential",
      agentName: agent.name,
      agentEmail: agent.email,
      agentPhone: agent.phone ?? null,
      clientName: r.name,
      clientEmail: r.email,
      clientPhone: r.phone,
      street: addr.street,
      city: addr.city,
      state: addr.state || "IL",
      zip: addr.zip,
      propertyType: "Single-family",
      condition: "Average / well maintained",
      upgrades: [],
      purpose: "Pricing check for a seller",
      branding: "SpaceMatch · a team of Real Broker",
      schools: "Include assigned schools",
      notes: [
        `AUTO from New Leads (${by === "auto" ? "lead asked for a value / more info" : `ordered by ${by}`}). Lofty lead ${r.loftyLeadId}, source ${r.source}.`,
        reply && `Their text: "${reply.slice(0, 300)}"`,
        missing && `The Lofty lead has no ${missing}: look it up (county / MLS). If the street matches more than one town, set needs_info.`,
        "Property type and condition are defaults (not from the seller): use MLS/county facts. For the team only: never send it to the lead.",
      ].filter(Boolean).join("\n"),
      userId: agent.id,
      submittedByEmail: SUBMITTED_BY,
      status: "submitted",
      statusNote: "Started from New Leads.",
    });
    const where = `${addr.street}${addr.city ? `, ${addr.city}` : ""}`;
    await tx.update(trackedLeads)
      .set({ cmaRequestId: cmaId, cmaAuto: null, history: addHistory(r, by === "auto" ? "Hub" : by, `CMA started for ${where}`), updatedAt: new Date() })
      .where(eq(trackedLeads.id, id));
    return done({ ok: true, cmaId });
  });
}

/** Staff button. */
export async function orderCma(actor: AuthUser, id: string) {
  const { res } = await start(id, actor.name, "");
  if (res.ok) return { ok: true, cmaId: res.cmaId };
  if (res.reason === "exists") throw conflict("A CMA is already started for this lead.");
  if (res.reason === "no_address") throw badRequest("Lofty has no address for this lead. Get it on the call, add it in Lofty, then try again.");
  throw badRequest(`Set NEW_LEADS_CMA_AGENT to an active Hub user (now ${config.newLeads.cmaAgent}).`);
}

/** Sync found a seller's "what's it worth" reply: start a CMA and tell the team to call. */
export async function autoCma(id: string, reply: string) {
  const { lead, addr, res } = await start(id, "auto", reply);
  if (!res.ok && res.reason === "exists") return;
  if (!config.newLeads.alerts || !/^\d+$/.test(lead.loftyLeadId)) return;
  const where = [addr.street, addr.city].filter(Boolean).join(", ");
  const headline = res.ok
    ? `CMA building for ${where}. It shows up in New Leads in about an hour.`
    : res.reason === "no_address"
      ? "Lofty has no address for them, so no CMA yet: get the address on the call, then tap Order CMA in New Leads."
      : res.reason === "daily_cap"
        ? "Today's auto-CMA limit is reached, so no CMA yet: tap Order CMA in New Leads or file one on /new."
        : "No CMA yet (NEW_LEADS_CMA_AGENT isn't an active Hub user): tap Order CMA once it's fixed.";
  const path = leadPath(lead.id);
  const title = `${lead.name} wants to know what it's worth`;
  const html = shell(
    title,
    `<p style="margin:0 0 14px;font-size:15px">"${esc(reply.slice(0, 300))}"</p><p style="margin:0 0 14px">${esc(headline)}</p><p style="margin:0 0 14px">Call them now to book a 15-minute call or a listing appointment. Don't send the CMA to the lead: walk them through it on the call.</p>`,
    { href: hubLink(path), label: "Open in New Leads" },
  );
  for (const to of config.newLeads.alertEmails) {
    await sendMail({ to, subject: `🏠 ${lead.name} asked for a value: "${reply.slice(0, 50)}"`, text: `${title}\n"${reply.slice(0, 300)}"\n${headline}\n${hubLink(path)}`, html, tag: "new-leads.value" })
      .catch(e => logger.warn("new-leads: value mail failed", { error: String(e) }));
  }
  await notify(config.newLeads.alertEmails, "leads", { title: `${lead.name} wants a value`, body: res.ok ? `CMA building for ${where} · call now` : `"${reply.slice(0, 100)}" · call now`, url: path })
    .catch(() => null);
}

/** The CMA builder marked a CMA ready: if New Leads started it, email + push the team. Never throws. */
export async function cmaReadyAlert(cmaId: string) {
  try {
    if (!config.newLeads.alerts) return;
    const db = getOrm();
    const [lead] = await db.select().from(trackedLeads).where(eq(trackedLeads.cmaRequestId, cmaId));
    if (!lead || !/^\d+$/.test(lead.loftyLeadId)) return;
    const [c] = await db.select().from(cmaRequests).where(eq(cmaRequests.id, cmaId));
    if (!c) return;
    const $ = (n?: number | null) => (n ? `$${Math.round(n).toLocaleString("en-US")}` : "");
    const range = c.valueLow && c.valueHigh ? `${$(c.valueLow)}–${$(c.valueHigh)}` : "";
    const list = c.agentListPrice ?? c.listPrice;
    const where = [c.street, c.city].filter(Boolean).join(", ");
    const path = leadPath(lead.id);
    const html = shell(
      `CMA ready: ${lead.name}`,
      `<p style="margin:0 0 14px;font-size:15px">${esc(where)}${range ? `<br>Value ${esc(range)}` : ""}${list ? ` · suggested list ${esc($(list))}` : ""}</p><p style="margin:0 0 14px">${esc(c.statusNote ?? "")}</p><p style="margin:0 0 14px">Call ${esc(lead.name)} to walk them through it and book the listing appointment. Don't send the PDF to the lead without Michael's OK.</p>`,
      { href: hubLink(path), label: "Open the CMA in New Leads" },
    );
    for (const to of config.newLeads.alertEmails) {
      await sendMail({ to, subject: `📊 CMA ready: ${lead.name}, ${where}${range ? ` (${range})` : ""}`, text: `CMA ready: ${lead.name}, ${where} ${range}\n${hubLink(path)}`, html, tag: "new-leads.cma-ready" })
        .catch(e => logger.warn("new-leads: cma-ready mail failed", { error: String(e) }));
    }
    await notify(config.newLeads.alertEmails, "leads", { title: `CMA ready: ${lead.name}`, body: `${where}${range ? ` · ${range}` : ""} · call them`, url: path }).catch(() => null);
  } catch (e) {
    logger.warn("new-leads: cma-ready alert failed", { error: String(e).slice(0, 200) });
  }
}

/** CMA cards for the board: id → what the page shows. */
export async function cmaCards(ids: string[]) {
  const out = new Map<string, { id: string; status: string; statusNote: string | null; address: string; valueLow: number | null; valueHigh: number | null; listPrice: number | null; pdfUrl: string | null; xlsxUrl: string | null }>();
  if (!ids.length) return out;
  const link = (key: string | null) => (key ? signedDownloadUrl(key).catch(() => null) : Promise.resolve(null));
  const rows = await getOrm().select().from(cmaRequests).where(inArray(cmaRequests.id, ids));
  await Promise.all(rows.map(async c => {
    const [pdfUrl, xlsxUrl] = await Promise.all([link(c.pdfKey), link(c.workbookKey)]);
    out.set(c.id, {
      id: c.id, status: c.status, statusNote: c.statusNote,
      address: [c.street, c.city].filter(Boolean).join(", "),
      valueLow: c.valueLow, valueHigh: c.valueHigh, listPrice: c.agentListPrice ?? c.listPrice,
      pdfUrl, xlsxUrl,
    });
  }));
  return out;
}
