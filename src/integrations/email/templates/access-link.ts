// Email with a one-time link: join the Hub (invite) or choose a new password (reset).
import { esc, shell } from "../layout.js";
import type { MailMessage } from "../mailer.js";

export type AccessLinkPurpose = "invite" | "reset";

export function accessLinkEmail(o: {
  to: string;
  purpose: AccessLinkPurpose;
  url: string;
  name?: string | null;
  invitedBy?: string | null;
  expiresIn: string; // "7 days", "24 hours"
}): MailMessage {
  const first = o.name?.trim().split(/\s+/)[0];
  const hi = first ? `Hi ${first},` : "Hi,";
  const invite = o.purpose === "invite";
  const subject = invite ? "You're invited to the SpaceMatch Agent Hub" : "Set a new password for the SpaceMatch Agent Hub";
  const title = invite ? "Welcome to SpaceMatch" : "Choose a new password";
  const lines = invite
    ? [
        `${o.invitedBy ? `${o.invitedBy} invited you` : "You're invited"} to join the SpaceMatch Agent Hub: your leads, listings, marketing and training in one place.`,
        "Tap the button below to choose your password and set up your account. It takes about a minute.",
      ]
    : ["A SpaceMatch admin sent you a link to choose a new password for the Agent Hub.", "Tap the button below to set it."];
  const footer = `This link works once and expires in ${o.expiresIn}. If you weren't expecting it, you can ignore this email.`;
  const cta = invite ? "Join the Hub" : "Set my password";

  const html = shell(
    title,
    `<p style="font-size:15px;line-height:1.55;color:#0A0A0A;margin:0 0 10px">${esc(hi)}</p>
     ${lines.map(l => `<p style="font-size:15px;line-height:1.55;color:#3a3833;margin:0 0 10px">${esc(l)}</p>`).join("")}`,
    { href: o.url, label: cta },
  ).replace(
    "</div>\n</div></body></html>",
    `<p style="font-size:12px;line-height:1.5;color:#6b665d;margin:18px 0 0">${esc(footer)}<br>Button not working? Paste this into your browser:<br><span style="word-break:break-all;color:#9C7434">${esc(o.url)}</span></p>
  </div>
</div></body></html>`,
  );
  const text = `${hi}\n\n${lines.join("\n\n")}\n\n${cta}: ${o.url}\n\n${footer}\n\nSpaceMatch Inc.`;
  return { to: o.to, subject, text, html, tag: `access-link:${o.purpose}` };
}
