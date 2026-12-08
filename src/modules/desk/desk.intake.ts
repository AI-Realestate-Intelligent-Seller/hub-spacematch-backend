// Lead Desk email intake (was convex/deskActions.ts scanIntake + desk.ts ingest): Peak Presence's
// "NEW YT SELLER LEAD" and "NEW YOUTUBE ADS APPOINTMENT" emails land on the desk as "To vet".
// Reads the reports mailbox (REPORTS_IMAP_*) — forward or route Peak Presence emails there.
// Not ported: copying the lead into Lofty (Lofty is read-only in this phase).
import { desc, eq, gt } from "drizzle-orm";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { readReportsMailbox } from "../../integrations/email/reports-mailbox.js";
import { newId } from "../../utils/id.js";
import { logger } from "../../utils/logger.js";
import { notify } from "../notifications/notification.service.js";
import { setSetting } from "../settings/setting.service.js";
import { listStaffEmails } from "../users/user.service.js";
import { deskLeads, type LeadData } from "./desk.model.js";

const SUBJECTS = ["NEW YT SELLER LEAD", "NEW YOUTUBE ADS APPOINTMENT"];
const SOURCE = "YouTube ads (Peak Presence)";
const SCAN_KEY = "desk:intakeScan";
const DAY = 864e5;

/** Name / phone / email / address from a lead email's text (same rules as the old parseLeadText). */
export function parseLeadText(raw: string): { name?: string; phone?: string; email?: string; address?: string } {
  const t = raw.replace(/&#39;/g, "'").replace(/&amp;/g, "&").replace(/\r/g, "");
  const grab = (re: RegExp) => t.match(re)?.[1]?.trim();
  const name = grab(/(?:^|\s)(?:Full\s+)?Name:\s*(.+?)(?=\s+(?:E-?mail|Phone|Address|Date|Message)\s*:|\n|$)/i);
  const email = grab(/([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/i);
  const phone = grab(/(\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4})/);
  let address = grab(/Address:\s*(.+?)(?=\s+React to this|\s+(?:Phone|E-?mail|Date)\s*:|\n|$)/i);
  if (address) address = address.replace(/,?\s*USA,?$/i, "").replace(/,\s*$/, "");
  return { name, phone, email, address };
}

export const normPhone = (p?: string) => {
  const d = (p ?? "").replace(/\D/g, "");
  if (d.length === 10) return `+1${d}`;
  if (d.length === 11 && d.startsWith("1")) return `+${d}`;
  return "";
};

/** Every 5–10 minutes (run-jobs) or the cron task: add new Peak Presence emails to the desk. */
export async function scanDeskIntake(opts: { days?: number } = {}) {
  if (!config.reportsMailbox.isConfigured) return { skipped: "The reports mailbox is not configured (REPORTS_IMAP_USER / REPORTS_IMAP_PASSWORD)." };
  const db = getOrm();
  const recentRows = () => db.select().from(deskLeads).where(gt(deskLeads.createdAt, new Date(Date.now() - 60 * DAY))).orderBy(desc(deskLeads.createdAt)).limit(500);
  let recent = await recentRows();
  const refs = () => new Set(recent.flatMap(r => [r.data.sourceRef ?? "", ...(r.data.mergedRefs ?? [])]).filter(Boolean));
  const { seen, messages } = await readReportsMailbox({
    gmail: `subject:(${SUBJECTS.map(s => `"${s}"`).join(" OR ")})`,
    subjects: SUBJECTS,
    sinceDays: opts.days ?? 2,
    max: 50,
    prefer: "text",
    known: async ids => { const k = refs(); return new Set(ids.filter(id => k.has(id))); },
  });
  let added = 0;
  let merged = 0;
  for (const m of messages.sort((a, b) => a.date - b.date)) {
    if (!SUBJECTS.some(s => m.subject.toUpperCase().includes(s))) continue;
    const raw = m.text.replace(/\s+/g, " ").trim();
    const p = parseLeadText(raw);
    if (!p.name && !p.phone) continue;
    const appt = /APPOINTMENT/i.test(m.subject);
    const when = raw.replace(/&amp;/g, "&").match(/Date & Time:\s*(.+?)(?=\s+[A-Z][a-z]+:|$)/)?.[1]?.replace(/\s*Add to.*$/, "").slice(0, 90);
    const notes = appt ? `Booked a phone appointment on Peak Presence's calendar${when ? `: ${when}` : ""}.` : undefined;
    // Same phone already on the desk (a lead + their booking email) → merge into it.
    const ph = normPhone(p.phone);
    const same = ph ? recent.find(r => normPhone(r.data.phone) === ph) : undefined;
    if (same) {
      const d = same.data;
      const data: LeadData = {
        ...d,
        name: d.name.includes(" ") || !(p.name ?? "").includes(" ") ? d.name : p.name!,
        email: d.email ?? p.email,
        details: p.address && !d.details.address ? { ...d.details, address: p.address } : d.details,
        notes: notes ? [d.notes, notes].filter(Boolean).join("\n").slice(0, 3000) : d.notes,
        mergedRefs: [...(d.mergedRefs ?? []), m.id].slice(-20),
        history: [...d.history, { at: Date.now(), by: "Hub", text: `Another ${SOURCE} email came in${notes ? `: ${notes}` : ""}` }].slice(-60),
      };
      await db.update(deskLeads).set({ data }).where(eq(deskLeads.id, same.id));
      same.data = data;
      merged++;
      continue;
    }
    const id = newId();
    await db.insert(deskLeads).values({
      id, stage: "to_vet", createdBy: "auto", createdAt: new Date(m.date),
      data: {
        source: SOURCE, sourceRef: m.id, leadType: "seller", name: (p.name ?? "Unknown").slice(0, 120),
        ...(p.phone ? { phone: p.phone } : {}), ...(p.email ? { email: p.email.toLowerCase() } : {}),
        details: p.address ? { address: p.address } : {}, ...(notes ? { notes } : {}), rawText: raw.slice(0, 3000),
        history: [{ at: Date.now(), by: "Hub", text: `Came in by email (${SOURCE})` }],
      },
    });
    added++;
    recent = await recentRows();
  }
  if (added) {
    await notify(await listStaffEmails(), "leads", { title: `${added} new lead${added > 1 ? "s" : ""} to vet`, body: `${SOURCE} · open the Lead Desk`, url: "/desk" }).catch(() => null);
  }
  const status = { at: Date.now(), seen, added, merged };
  await setSetting(SCAN_KEY, status, "system");
  logger.info("Lead Desk intake", status);
  return status;
}
