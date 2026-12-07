import { eq } from "drizzle-orm";
import { getOrm } from "../../db/client.js";
import { esc, hubLink, shell } from "../../integrations/email/layout.js";
import { sendMail } from "../../integrations/email/mailer.js";
import { listStaffEmails } from "../users/user.service.js";
import { notify } from "../notifications/notification.service.js";
import { deskLeads } from "./desk.model.js";

export async function notifyDesk(id: string, kind: string, token: string | null) {
  const [row] = await getOrm().select().from(deskLeads).where(eq(deskLeads.id, id));
  if (!row || row.token !== token) return;
  if ((kind === "booked" || kind === "reminder") && row.stage !== "booked") return;
  if ((kind === "declined" || kind === "reschedule") && row.stage !== "needs_agent") return;
  if (kind === "cancelled" && row.stage !== "to_vet") return;
  const toAgent = kind === "booked" || kind === "cancelled";
  const recipients = toAgent ? (row.agentEmail ? [row.agentEmail] : []) : await listStaffEmails();
  if (!recipients.length) return;
  const title = kind === "booked" ? "New appointment" : kind === "cancelled" ? "Appointment cancelled"
    : kind === "reminder" ? "Appointment awaiting confirmation" : "Appointment needs rebooking";
  const when = row.data.apptStart ? new Date(row.data.apptStart).toLocaleString("en-US", { timeZone: "America/Chicago", dateStyle: "medium", timeStyle: "short" }) : "";
  const text = `${row.data.name}${when ? ` · ${when} Chicago time` : ""}`;
  const url = hubLink(kind === "booked" && token ? `/a/${token}` : toAgent ? "/appointments" : `/desk?open=${encodeURIComponent(id)}`);
  const sent = await Promise.all(recipients.map(to => sendMail({
    to, subject: title, text: `${title}\n${text}\n${url}`,
    html: shell(title, `<p>${esc(text)}</p>`, { href: url, label: "Open appointment" }), tag: "desk.notice",
  })));
  if (sent.some(result => result.status === "failed")) throw new Error("Appointment email delivery failed.");
  await notify(recipients, toAgent ? "leads" : "team", {
    title,
    body: text,
    url: kind === "booked" && token ? `/a/${token}` : toAgent ? "/appointments" : `/desk?open=${encodeURIComponent(id)}`,
  });
}
