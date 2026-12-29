// Admin panel › Notifications › "Send email reminder": asks someone to turn on phone notifications.
import { esc, shell } from "../layout.js";
import type { MailMessage } from "../mailer.js";

export function notificationsReminderEmail(o: { to: string; name?: string | null; settingsUrl: string }): MailMessage {
  const first = o.name?.trim().split(/\s+/)[0];
  const hi = first ? `Hi ${first},` : "Hi,";
  const intro = "Your SpaceMatch Hub notifications are off. Turn them on so new leads, bookings and CMA updates reach you right away.";
  const how = "Open the Hub settings with the button below and turn on Notifications. Do it on each phone or computer you use.";
  const iphone = "On an iPhone or iPad, add the Hub to your Home Screen first, then open it from there.";
  const p = (s: string, color = "#3a3833") => `<p style="font-size:15px;line-height:1.55;color:${color};margin:0 0 10px">${esc(s)}</p>`;
  return {
    to: o.to,
    subject: "Turn on your SpaceMatch Hub notifications",
    text: `${hi}\n\n${intro}\n\n${how}\n\n${o.settingsUrl}\n\n${iphone}\n\nSpaceMatch Inc.`,
    html: shell("Turn on notifications", p(hi, "#0A0A0A") + p(intro) + p(how) + p(iphone, "#6b665d"), { href: o.settingsUrl, label: "Open notification settings" }),
    tag: "notifications-reminder",
  };
}
