// Public QR landing (/v/<code> on the frontend): no sign-in. A scan is counted per home; a reply becomes a lead in
// the agent's Hub inbox (forms inbox, form id "mailer-reply") and the agent is emailed. No owner names are sent
// to the page: it's public. Was mailers.scan / mailers.reply in Convex. (Lofty stays read-only: no lead push.)
import { eq, sql } from "drizzle-orm";
import { Router } from "express";
import { z } from "zod";
import { getOrm } from "../../db/client.js";
import { badRequest } from "../../utils/http-error.js";
import { newId } from "../../utils/id.js";
import { formSubmissions } from "../forms/form.model.js";
import { enqueue } from "../jobs/job.service.js";
import { findActiveUserByEmail } from "../users/user.service.js";
import { DESIGN_TITLES } from "./mail-order.mail.js";
import { mailCampaigns, mailHouseholds, type MailCampaign } from "./mailer.model.js";
import * as repo from "./mailer.repository.js";

export const MAILER_FORM_ID = "mailer-reply";
const OFFICE_PHONE = "(773) 985-7153";
const TEAM_EMAIL = "team@spacematchinc.com";

const cleanCode = (raw: string) => raw.toUpperCase().replace(/[^0-9A-Z]/g, "").slice(0, 8);
const slug = (name: string) => name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
const s = (x: string | undefined, max = 200) => (x ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);

async function agentCard(c: MailCampaign) {
  const u = await findActiveUserByEmail(c.agentEmail).catch(() => undefined);
  const name = u?.name ?? c.agentName;
  return { name, phone: u?.phone ?? OFFICE_PHONE, email: u?.email ?? c.agentEmail ?? TEAM_EMAIL, slug: slug(name) };
}

export const mailerPublicRoutes = Router();
mailerPublicRoutes.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

async function lookup(code: string) {
  if (code.length === 6) {
    const home = await repo.homeByCode(code);
    if (home) return home;
  }
  if (code.length !== 6 && code.length !== 8) return null;
  const [c] = await getOrm().select().from(mailCampaigns).where(eq(mailCampaigns.wpCode, code));
  return c ? { h: null, c } : null;
}

// Match campaign-wide Wise Pelican replies to a listed home when the street is identifiable.
const streetKey = (address: string) => (address.toLowerCase().split(",")[0] ?? "")
  .replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(word => word && !/^(n|s|e|w|north|south|east|west)$/.test(word)).slice(0, 2).join(" ");

mailerPublicRoutes.get("/:code", async (req, res) => {
  const r = await lookup(cleanCode(String(req.params.code)));
  if (!r) {
    res.status(404).json({ error: { code: "not_found", message: "We couldn't find that code." } });
    return;
  }
  const { h, c } = r;
  if (req.query.repeat !== "1") {
    if (h) await repo.recordScan(h);
    else await getOrm().update(mailCampaigns).set({ scans: sql`${mailCampaigns.scans} + 1`, wpScans: sql`${mailCampaigns.wpScans} + 1` }).where(eq(mailCampaigns.id, c.id));
  }
  res.json({ code: h?.code ?? c.wpCode, propAddr: h?.propAddr ?? "", propShort: h?.propShort ?? "", replied: !!h?.leadAt, design: c.design, agent: await agentCard(c), askAddress: !h });
});

const replyBody = z.object({
  fullName: z.string().max(200),
  email: z.string().max(200).default(""),
  phone: z.string().max(60).default(""),
  timeline: z.string().max(100),
  want: z.string().max(120),
  notes: z.string().max(2000).optional(),
  propAddr: z.string().max(200).optional(),
  website: z.string().max(200).optional(), // honeypot: people never fill it
});

/** POST /public/mailers/:code/reply → a lead for the agent. */
mailerPublicRoutes.post("/:code/reply", async (req, res) => {
  const a = replyBody.parse(req.body ?? {});
  if (a.website) {
    res.json({ ok: true });
    return;
  }
  const r = await lookup(cleanCode(String(req.params.code)));
  if (!r) throw badRequest("This code wasn't found. Please call or text us instead.");
  const { c } = r;
  const typedAddress = s(a.propAddr, 160);
  if (!r.h && typedAddress.length < 5) throw badRequest("Please add the address of your home.");
  const street = streetKey(typedAddress);
  const matched = !r.h && /^\d/.test(street)
    ? (await repo.homesOf(c.id)).filter(home => [home.propAddr, home.mailAddr].some(addr => streetKey(addr) === street))
    : [];
  const h = r.h ?? (matched.length === 1 ? matched[0] : undefined);
  const propertyAddress = r.h?.propAddr ?? typedAddress;
  const fullName = s(a.fullName, 80);
  const email = s(a.email, 120).toLowerCase();
  const phone = s(a.phone, 30);
  if (fullName.length < 2) throw badRequest("Please add your name");
  if (!email && !phone) throw badRequest("Please add an email or a phone number so we can reach you");
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw badRequest("That email doesn't look right");
  if (phone && phone.replace(/\D/g, "").length < 10) throw badRequest("That phone number doesn't look right");
  const agent = await agentCard(c);
  const answers: Record<string, string> = { Name: fullName };
  if (phone) answers.Phone = phone;
  if (email) answers.Email = email;
  answers.Property = propertyAddress;
  answers["Thinking of selling"] = s(a.timeline, 60);
  answers["Would like"] = s(a.want, 80);
  if (s(a.notes)) answers.Notes = s(a.notes, 1000);
  if (h) answers["Mailed to"] = [h.nameLine, h.mailAddr, `${h.mailCity} ${h.mailState} ${h.mailZip}`.trim()].filter(Boolean).join(", ");
  answers.Mailer = `${c.name} (${DESIGN_TITLES[c.design] ?? c.design})`;
  answers["Mailer code"] = r.h?.code ?? c.wpCode ?? "";
  const id = newId();
  await getOrm().transaction(async tx => {
    const [current] = await tx.select({ id: mailCampaigns.id }).from(mailCampaigns).where(eq(mailCampaigns.id, c.id)).for("update");
    if (!current) throw badRequest("This mailing no longer exists.");
    const [currentHome] = h ? await tx.select().from(mailHouseholds).where(eq(mailHouseholds.id, h.id)).for("update") : [];
    await tx.insert(formSubmissions).values({
        id,
        formId: MAILER_FORM_ID,
        agentEmail: agent.email.toLowerCase(),
        agentName: agent.name,
        audience: "client",
        contactName: fullName,
        contactEmail: email || null,
        contactPhone: phone || null,
        propertyAddress,
        answers,
        isLead: true,
        status: "new",
    });
    const now = new Date();
    // A reply on a household QR proves the household reached the page, even if the scan GET
    // was skipped or cached. A shared Wise Pelican URL does not identify a scanned household.
    const firstScan = Boolean(r.h && currentHome?.scans === 0);
    if (currentHome) {
      await tx.update(mailHouseholds).set({
        leadAt: currentHome.leadAt ?? now,
        submissionId: id,
        ...(firstScan ? { scans: 1, firstScanAt: currentHome.firstScanAt ?? now, lastScanAt: now } : {}),
      }).where(eq(mailHouseholds.id, currentHome.id));
    }
    if (!currentHome?.leadAt || firstScan) {
      await tx.update(mailCampaigns).set({
        leads: sql`${mailCampaigns.leads} + ${currentHome?.leadAt ? 0 : 1}`,
        ...(firstScan ? { scans: sql`${mailCampaigns.scans} + 1`, scannedHouseholds: sql`${mailCampaigns.scannedHouseholds} + 1` } : {}),
      }).where(eq(mailCampaigns.id, c.id));
    }
    await enqueue("forms.received", { submissionId: id }, new Date(), tx);
  });
  res.json({ ok: true });
});
