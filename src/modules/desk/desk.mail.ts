import { eq } from "drizzle-orm";
import { getOrm } from "../../db/client.js";
import { nextChicagoHour } from "../../shared/chicago.js";
import { enqueue } from "../jobs/job.service.js";
import { esc, hubLink, shell } from "../../integrations/email/layout.js";
import { sendMail } from "../../integrations/email/mailer.js";
import { listStaffEmails } from "../users/user.service.js";
import { notify } from "../notifications/notification.service.js";
import { deskLeads } from "./desk.model.js";

const OUTCOME_LINKS: [string, string][] = [["met", "Met, following up"], ["signed", "Signed"], ["rescheduled", "Rescheduled"], ["no_show", "No-show"], ["not_fit", "Not a fit"]];
const KIND_LABEL: Record<string, string> = { listing: "Listing appointment", phone: "Phone call", video: "Video call", office: "Office meeting", showing: "Showing" };
const chicago = (t: number) => new Date(t).toLocaleString("en-US", { timeZone: "America/Chicago", dateStyle: "medium", timeStyle: "short" });

/** "How did it go?" to the agent, 1 hour after the appointment (and once more the next morning at 9). */
async function askOutcome(row: typeof deskLeads.$inferSelect, reminder: boolean) {
  if (!row.agentEmail || !row.token || row.data.outcome || (row.stage !== "booked" && row.stage !== "accepted")) return;
  const link = hubLink(`/a/${row.token}`);
  const title = `${reminder ? "Reminder: " : ""}How did it go with ${row.data.name}?`;
  const what = `${KIND_LABEL[row.data.apptKind ?? ""] ?? "Appointment"} on ${row.data.apptStart ? chicago(row.data.apptStart) : ""}`;
  const buttons = OUTCOME_LINKS.map(([id, label]) =>
    `<a href="${esc(`${link}?outcome=${id}`)}" style="display:inline-block;margin:0 8px 8px 0;padding:10px 14px;border-radius:10px;background:${id === "met" || id === "signed" ? "#0A0A0A;color:#fff" : "#F3EBDD;color:#0A0A0A"};text-decoration:none;font-weight:600">${esc(label)}</a>`).join("");
  const sent = await sendMail({
    to: row.agentEmail, subject: title, tag: "desk.outcome",
    text: `${title}\n${what}\nLog it: ${OUTCOME_LINKS.map(([id, label]) => `${label}: ${link}?outcome=${id}`).join("\n")}`,
    html: shell(title, `<p style="margin:0 0 14px">${esc(what)}. One tap:</p><p>${buttons}</p>`),
  });
  if (sent.status === "failed") throw new Error("Outcome email delivery failed.");
  await notify(row.agentEmail, "leads", { title, body: "One tap to log the outcome.", url: `/a/${row.token}` });
  if (!reminder) {
    // Still no answer: one reminder the next morning at 9 (at least 12 hours later).
    await enqueue("desk.notice", { id: row.id, kind: "outcome-nudge", token: row.token }, new Date(nextChicagoHour(Date.now() + 12 * 36e5, 9)));
  }
}

/** An agent signed a Lead Desk lead: tell the staff (admins + ops). */
async function signedNote(row: typeof deskLeads.$inferSelect) {
  if (row.data.outcome !== "signed") return;
  const recipients = await listStaffEmails();
  const title = `Signed: ${row.data.name} with ${row.data.agentName ?? "an agent"}`;
  const text = `${row.data.agentName ?? "An agent"} signed ${row.data.name} from ${row.data.source}.${row.data.outcomeNote ? ` ${row.data.outcomeNote}` : ""}`;
  await Promise.all(recipients.map(to => sendMail({
    to, subject: `🎉 ${title} (${row.data.source})`, text: `${text}\n${hubLink("/desk")}`, tag: "desk.signed",
    html: shell(title, `<p>${esc(text)}</p>`, { href: hubLink("/desk"), label: "Open the Lead Desk" }),
  })));
}

export async function notifyDesk(id: string, kind: string, token: string | null) {
  const [row] = await getOrm().select().from(deskLeads).where(eq(deskLeads.id, id));
  if (!row || row.token !== token) return;
  if (kind === "outcome" || kind === "outcome-nudge") return askOutcome(row, kind === "outcome-nudge");
  if (kind === "signed") return signedNote(row);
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
