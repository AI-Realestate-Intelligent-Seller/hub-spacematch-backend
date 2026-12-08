// Welcome email: sent once, when someone finishes joining (set their first password from an invite,
// or confirmed their email after signing up).
import { esc, shell } from "../layout.js";
import type { MailMessage } from "../mailer.js";

export function welcomeEmail(o: { to: string; name?: string | null; hubUrl: string }): MailMessage {
  const first = o.name?.trim().split(/\s+/)[0];
  const hi = first ? `Hi ${first},` : "Hi,";
  const intro = "Welcome to the SpaceMatch Agent Hub. Your account is ready.";
  const steps = [
    "Add your details: your name, cell number and license number (it goes on your CMAs and marketing).",
    "Take the 2-minute tour: it shows where your leads, listings, marketing and training live.",
    "Turn on notifications on your phone so new leads reach you right away.",
  ];
  const help = "Questions? Tap Get help in the Hub and the right person on the team gets it.";
  const html = shell(
    "Welcome to SpaceMatch",
    `<p style="font-size:15px;line-height:1.55;color:#0A0A0A;margin:0 0 10px">${esc(hi)}</p>
     <p style="font-size:15px;line-height:1.55;color:#3a3833;margin:0 0 10px">${esc(intro)}</p>
     <p style="font-size:15px;line-height:1.55;color:#3a3833;margin:0 0 6px">To get started:</p>
     <ol style="font-size:15px;line-height:1.55;color:#3a3833;margin:0 0 10px;padding-left:20px">${steps.map(s => `<li style="margin:0 0 4px">${esc(s)}</li>`).join("")}</ol>
     <p style="font-size:14px;line-height:1.55;color:#6b665d;margin:0 0 10px">${esc(help)}</p>`,
    { href: o.hubUrl, label: "Open the Hub" },
  );
  const text = `${hi}\n\n${intro}\n\nTo get started:\n${steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}\n\nOpen the Hub: ${o.hubUrl}\n\n${help}\n\nSpaceMatch Inc.`;
  return { to: o.to, subject: "Welcome to the SpaceMatch Agent Hub", text, html, tag: "welcome" };
}
