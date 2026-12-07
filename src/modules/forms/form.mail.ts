import { eq } from "drizzle-orm";
import { getOrm } from "../../db/client.js";
import { hubLink, shell } from "../../integrations/email/layout.js";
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
