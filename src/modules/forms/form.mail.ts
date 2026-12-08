import { and, eq, isNull } from "drizzle-orm";
import { getOrm } from "../../db/client.js";
import { config } from "../../config/index.js";
import { esc, hubLink, shell, table } from "../../integrations/email/layout.js";
import { sendMail } from "../../integrations/email/mailer.js";
import { notify } from "../notifications/notification.service.js";
import { formTitleOf } from "./form-catalog.js";
import { formSubmissions } from "./form.model.js";

export async function notifyFormReceived(id: string) {
  const [row] = await getOrm().select().from(formSubmissions).where(eq(formSubmissions.id, id)).limit(1);
  if (!row) return;
  const title = formTitleOf(row.formId);
  const href = hubLink(`/inbox?open=${encodeURIComponent(id)}`);
  const result = await sendMail({
    to: row.agentEmail ?? "team@spacematchinc.com",
    subject: `New submission · ${title}`,
    text: `A new form response is in your Hub inbox.\n${href}`,
    html: shell("New form response", "<p>A new response is in your Hub inbox.</p>", { href, label: "Open response" }),
    tag: "forms.received",
  });
  if (result.status === "failed") throw new Error("Form notification delivery failed.");
}

/**
 * Phone/browser notification for a new (or reassigned) response, sent right away from the request
 * (the email above goes through the job queue, which can lag minutes). Never throws.
 * Why SpaceMatch requests push the agent themselves (why.service).
 */
export async function pushFormReceived(id: string) {
  try {
    const [row] = await getOrm().select().from(formSubmissions).where(eq(formSubmissions.id, id)).limit(1);
    if (!row?.agentEmail || row.formId === "why-spacematch") return;
    const title = formTitleOf(row.formId);
    await notify(row.agentEmail, row.isLead ? "leads" : "team", {
      title: row.isLead ? `New lead: ${row.contactName}` : `New response: ${title}`,
      body: [title, row.contactPhone, row.propertyAddress].filter(Boolean).join(" · "),
      url: `/inbox?open=${encodeURIComponent(id)}`,
    });
  } catch {
    // notifications are best-effort
  }
}

/** Job "forms.escalate", 1 hour after a lead form came in: still "new" → email FORM_ESCALATION_TO once. */
export async function escalateIfUnanswered(id: string) {
  const [row] = await getOrm().update(formSubmissions).set({ escalatedAt: new Date() })
    .where(and(eq(formSubmissions.id, id), eq(formSubmissions.status, "new"), isNull(formSubmissions.escalatedAt)))
    .returning();
  if (!row) return; // contacted, done, gone, or already escalated
  const title = formTitleOf(row.formId);
  const href = hubLink(`/inbox?open=${encodeURIComponent(id)}`);
  const heading = `Unanswered lead (1 hour): ${row.contactName}`;
  const rows: [string, string][] = [["Phone", row.contactPhone ?? ""], ["Email", row.contactEmail ?? ""], ["Property", row.propertyAddress ?? ""]];
  const html = shell(heading, `<p style="margin:0 0 14px">${esc(title)} for <b>${esc(row.agentName || "the team")}</b> has not been marked contacted.</p>${table(rows)}`, { href, label: "Open lead" });
  for (const to of config.forms.escalationTo) {
    const sent = await sendMail({ to, subject: `⚠️ Lead not contacted after 1 hour: ${row.contactName}`, text: `${heading}\n${title} for ${row.agentName || "the team"}\n${href}`, html, tag: "forms.escalate" });
    if (sent.status === "failed") throw new Error("Escalation email delivery failed.");
  }
  await notify(config.forms.escalationTo, "leads", { title: `Lead not contacted: ${row.contactName}`, body: `${title} · ${row.agentName || "Team"} · 1 hour`, url: `/inbox?open=${encodeURIComponent(id)}` }).catch(() => null);
}
