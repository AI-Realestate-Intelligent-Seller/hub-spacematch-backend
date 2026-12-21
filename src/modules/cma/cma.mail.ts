// "Extra CMA needs your OK" (was notify.cmaApprovalNeeded): to admins when a request is over the limit.
import { esc, hubLink, shell, table, textTable } from "../../integrations/email/layout.js";
import { sendMail } from "../../integrations/email/mailer.js";
import { notify } from "../notifications/notification.service.js";
import type { CmaRequestRow } from "./cma.model.js";

/** One CMA waiting for approval: a request from the form, or a listing CMA from the CMA Builder. */
export type ApprovalMail = { agentName: string; address: string; note: string; client?: string; purpose?: string };

export async function mailApprovalNeeded(r: ApprovalMail, admins: string[]) {
  const rows: [string, string][] = [
    ["Agent", r.agentName],
    ...(r.client ? [["Client", r.client] as [string, string]] : []),
    ["Address", r.address],
    ...(r.purpose ? [["Purpose", r.purpose] as [string, string]] : []),
  ];
  const title = "Extra CMA needs your OK";
  if (!admins.length) return;
  // One email to all admins (not one SMTP send each) and the push at the same time. The agent's
  // request is already saved: wait at most a few seconds, then answer; slow SMTP finishes in the
  // background (sendMail logs failures and never throws).
  const work = Promise.allSettled([
    sendMail({
      to: admins.join(", "),
      subject: `CMA approval: ${r.agentName} — ${r.address}`,
      html: shell(title, `<p style="margin:0 0 14px">${esc(r.note)}</p>${table(rows)}`, { href: hubLink("/requests"), label: "Approve or decline" }),
      text: `${title}\n\n${r.note}\n\n${textTable(rows)}\n\nApprove or decline: ${hubLink("/requests")}`,
      tag: "cma:approval-needed",
    }),
    notify(admins, "team", { title: `Extra CMA: ${r.agentName}`, body: `${r.address} · approve or decline`, url: "/requests" }),
  ]);
  await Promise.race([work, new Promise(resolve => setTimeout(resolve, 3000))]);
}

/** To the agent when the CMA team finishes or needs more from them (push only; the request page shows it). */
export async function notifyAgentStatus(r: CmaRequestRow, status: string, note?: string) {
  const address = `${r.street}${r.unit ? ` #${r.unit}` : ""}`;
  if (status === "ready") {
    await notify(r.agentEmail, "cma", { title: `CMA ready: ${address}`, body: `For ${r.clientName} · PDF and workbook are in the Hub`, url: "/requests" });
  } else if (status === "needs_info") {
    await notify(r.agentEmail, "cma", { title: `CMA needs info: ${address}`, body: note || "Open the request to add what's missing.", url: `/requests/${r.id}/edit` });
  }
}
