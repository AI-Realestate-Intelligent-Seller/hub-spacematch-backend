// Public QR landing (/v/<code> on the frontend): no sign-in. A scan is counted per home; a reply becomes a lead in
// the agent's Hub inbox (forms inbox, form id "mailer-reply") and the agent is emailed. No owner names are sent
// to the page: it's public. Was mailers.scan / mailers.reply in Convex. (Lofty stays read-only: no lead push.)
import { Router } from "express";
import { z } from "zod";
import { getOrm } from "../../db/client.js";
import { badRequest } from "../../utils/http-error.js";
import { newId } from "../../utils/id.js";
import { formSubmissions } from "../forms/form.model.js";
import { enqueue } from "../jobs/job.service.js";
import { findActiveUserByEmail } from "../users/user.service.js";
import { DESIGN_TITLES } from "./mail-order.mail.js";
import type { MailCampaign } from "./mailer.model.js";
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

/** GET /public/mailers/:code?repeat=1 → logs the scan (not on a repeat view) and returns what the page shows. */
mailerPublicRoutes.get("/:code", async (req, res) => {
  const code = cleanCode(String(req.params.code));
  const r = code.length === 6 ? await repo.homeByCode(code) : null;
  if (!r) {
    res.status(404).json({ error: { code: "not_found", message: "We couldn't find that code." } });
    return;
  }
  if (req.query.repeat !== "1") await repo.recordScan(r.h);
  res.json({ code: r.h.code, propAddr: r.h.propAddr, propShort: r.h.propShort, replied: !!r.h.leadAt, design: r.c.design, agent: await agentCard(r.c) });
});

const replyBody = z.object({
  fullName: z.string().max(200),
  email: z.string().max(200).default(""),
  phone: z.string().max(60).default(""),
  timeline: z.string().max(100),
  want: z.string().max(120),
  notes: z.string().max(2000).optional(),
  website: z.string().max(200).optional(), // honeypot: people never fill it
});

/** POST /public/mailers/:code/reply → a lead for the agent. */
mailerPublicRoutes.post("/:code/reply", async (req, res) => {
  const a = replyBody.parse(req.body ?? {});
  if (a.website) {
    res.json({ ok: true });
    return;
  }
  const r = await repo.homeByCode(cleanCode(String(req.params.code)));
  if (!r) throw badRequest("This code wasn't found. Please call or text us instead.");
  const { h, c } = r;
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
  answers.Property = h.propAddr;
  answers["Thinking of selling"] = s(a.timeline, 60);
  answers["Would like"] = s(a.want, 80);
  if (s(a.notes)) answers.Notes = s(a.notes, 1000);
  answers["Mailed to"] = [h.nameLine, h.mailAddr, `${h.mailCity} ${h.mailState} ${h.mailZip}`.trim()].filter(Boolean).join(", ");
  answers.Mailer = `${c.name} (${DESIGN_TITLES[c.design] ?? c.design})`;
  answers["Mailer code"] = h.code;
  const id = newId();
  await getOrm()
    .insert(formSubmissions)
    .values({
      id,
      formId: MAILER_FORM_ID,
      agentEmail: agent.email.toLowerCase(),
      agentName: agent.name,
      audience: "client",
      contactName: fullName,
      contactEmail: email || null,
      contactPhone: phone || null,
      propertyAddress: h.propAddr,
      answers,
      isLead: true,
      status: "new",
    });
  await repo.recordLead(h, id);
  await enqueue("forms.received", { submissionId: id }); // emails the agent: "new lead in your inbox"
  res.json({ ok: true });
});
