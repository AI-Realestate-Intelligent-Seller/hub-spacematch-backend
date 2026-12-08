// Emails about accounts (deletion requests).
import { esc, hubLink, shell, table } from "../../integrations/email/layout.js";
import { sendMail } from "../../integrations/email/mailer.js";
import { notify } from "../notifications/notification.service.js";

/** An agent asked to delete their account: tell every admin (email + push). */
export async function notifyDeletionRequested(admins: string[], u: { name: string; email: string; reason: string }) {
  if (!admins.length) return;
  const href = hubLink("/admin-panel/users?status=deletion");
  const title = `${u.name} asked to delete their account`;
  const html = shell(
    title,
    `<p style="margin:0 0 14px">Their access is already revoked. Open Users in the admin panel to restore access, look at the account (view only), or delete it permanently.</p>${table([["Name", u.name], ["Email", u.email], ["Reason", u.reason || "(none given)"]])}`,
    { href, label: "Open Users" },
  );
  await Promise.all(admins.map(to => sendMail({ to, subject: `Account deletion request: ${u.name}`, text: `${title}\n${u.email}\nReason: ${u.reason || "(none given)"}\n${href}`, html, tag: "users.deletion" })));
  await notify(admins, "team", { title, body: `${u.email} · access revoked, waiting for you`, url: "/admin-panel/users?status=deletion" }).catch(() => null);
}
