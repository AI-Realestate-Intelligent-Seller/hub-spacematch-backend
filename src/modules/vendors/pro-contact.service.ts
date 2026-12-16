// spacematchinc.com /trusted-local-pros (was convex/proIntro.ts): a pro's contact details stay hidden
// until the visitor leaves their name and an email or phone. Each unlock is a lead in the Hub inbox
// (team inbox, no agent). The same visitor within 24 hours gets the pro added to their open request
// instead of a new lead and a new email.
import { and, desc, eq, gt } from "drizzle-orm";
import { getOrm } from "../../db/client.js";
import { badRequest, notFound } from "../../utils/http-error.js";
import { newId } from "../../utils/id.js";
import { enqueue } from "../jobs/job.service.js";
import { formSubmissions } from "../forms/form.model.js";
import * as repo from "./vendor.repository.js";

export const PRO_FORM_ID = "pro-intro";
const DAY = 24 * 60 * 60 * 1000;
const clean = (s: string | undefined, max = 200) => (s ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);
const digits = (s: string) => s.replace(/\D/g, "");

export type ProContactInput = {
  id: string; fullName: string; email?: string; phone?: string; need?: string; page?: string;
  website?: string; // honeypot: a hidden field people never fill in
};

export async function proContact(a: ProContactInput) {
  const x = await repo.findVendor(a.id);
  if (!x || x.private || x.hidden || !x.onWebsite) throw notFound("This pro is no longer listed.");
  const contact = { name: x.name, company: x.company, phone: x.phone, email: x.email, website: x.website };
  if (a.website?.trim()) return { ok: true, contact: {} }; // bots get nothing

  const fullName = clean(a.fullName, 80);
  const email = clean(a.email, 120).toLowerCase();
  const phone = clean(a.phone, 30);
  if (fullName.length < 2) throw badRequest("Please add your name.");
  if (!email && !phone) throw badRequest("Please add an email or a phone number.");
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw badRequest("That email doesn't look right.");
  if (phone && digits(phone).length < 10) throw badRequest("That phone number doesn't look right.");

  const pro = [x.name, x.company && x.company !== x.name ? x.company : "", [x.category, x.subcategory].filter(Boolean).join(" / ")]
    .filter(Boolean).join(" · ");
  const need = clean(a.need, 500);
  const page = clean(a.page, 300);

  await getOrm().transaction(async db => {
    // Same visitor in the last 24h → add this pro to their open request (no new lead, no new email).
    const recent = await db.select().from(formSubmissions)
      .where(and(eq(formSubmissions.formId, PRO_FORM_ID), gt(formSubmissions.createdAt, new Date(Date.now() - DAY))))
      .orderBy(desc(formSubmissions.createdAt)).limit(200);
    const prev = recent.find(s =>
      (email && s.contactEmail === email) || (phone && s.contactPhone && digits(s.contactPhone) === digits(phone)));
    if (prev) {
      const list = prev.answers["Pros requested"] ?? "";
      if (list.includes(pro) && (!need || (prev.answers["Looking for help with"] ?? "").includes(need))) return;
      const answers = { ...prev.answers };
      if (!list.includes(pro)) answers["Pros requested"] = `${list}\n${pro}`.trim().slice(0, 3000);
      if (need && !(prev.answers["Looking for help with"] ?? "").includes(need)) {
        answers["Looking for help with"] = `${prev.answers["Looking for help with"] ?? ""}\n${need}`.trim().slice(0, 1500);
      }
      if (email && !answers.Email) answers.Email = email;
      if (phone && !answers.Phone) answers.Phone = phone;
      await db.update(formSubmissions).set({
        answers,
        ...(email && !prev.contactEmail ? { contactEmail: email } : {}),
        ...(phone && !prev.contactPhone ? { contactPhone: phone } : {}),
      }).where(eq(formSubmissions.id, prev.id));
      return;
    }

    const answers: Record<string, string> = { Name: fullName };
    if (phone) answers.Phone = phone;
    if (email) answers.Email = email;
    answers["Pros requested"] = pro;
    if (need) answers["Looking for help with"] = need;
    answers.Source = page || "spacematchinc.com/trusted-local-pros";
    const id = newId();
    await db.insert(formSubmissions).values({
      id,
      formId: PRO_FORM_ID,
      audience: "client",
      contactName: fullName,
      contactEmail: email || null,
      contactPhone: phone || null,
      answers,
      isLead: true,
      status: "new",
    });
    await enqueue("forms.received", { submissionId: id }, new Date(), db); // emails the team inbox
    await enqueue("forms.escalate", { submissionId: id }, new Date(Date.now() + 60 * 60000), db); // not contacted in 1h
  });
  return { ok: true, contact };
}
