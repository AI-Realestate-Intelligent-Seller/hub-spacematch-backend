// Emails for "Mail it for me": cards ready to pay, mailed (or test run done), stopped.
import { config } from "../../config/index.js";
import { esc, hubLink, shell, table, textTable } from "../../integrations/email/layout.js";
import { sendMail } from "../../integrations/email/mailer.js";
import { logger } from "../../utils/logger.js";
import { pushToEmail } from "../announcements/announcement.service.js";
import { listStaffEmails } from "../users/user.service.js";
import type { MailDrop, SellerListOrder } from "../seller-lists/seller-list.model.js";
import type { MailCampaign } from "./mailer.model.js";

export const CARD_PRICE = 1.16; // print + postage + the done-for-you build, per card (Michael 2026-11-02)
export const DESIGN_TITLES: Record<string, string> = {
  justlisted: "Just listed",
  staging: "Same home, sells like a different one",
  value: "Your home has a number",
  launch: "Most homes get listed. Ours get launched.",
  team: "Your agent, backed by a whole team",
  buyers: "Is there already a buyer for your home?",
  netsheet: "Know what you'll walk away with (net sheet)",
  market: "What did the homes near you sell for?",
  spring: "Spring head start game plan",
};
export const shortTitle = (d: string) => (DESIGN_TITLES[d] ?? d).split(/[.?(]/)[0]!.trim();
const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { timeZone: "America/Chicago", weekday: "short", month: "short", day: "numeric" });

async function paymentPeople(): Promise<string[]> {
  if (config.reelStudio.alertEmail) return [config.reelStudio.alertEmail];
  if (config.reelStudio.confirmers.length) return config.reelStudio.confirmers;
  return listStaffEmails();
}

async function send(to: string, subject: string, title: string, bodyHtml: string, rows: [string, string][], cta: { href: string; label: string }, tag: string) {
  const r = await sendMail({
    to,
    subject,
    html: shell(title, `${bodyHtml}${rows.length ? table(rows) : ""}`, cta),
    text: `${title}\n\n${bodyHtml.replace(/<[^>]+>/g, "")}\n${rows.length ? `\n${textTable(rows)}\n` : ""}\n${cta.label}: ${cta.href}`,
    tag,
  }).catch(e => ({ status: "failed" as const, error: String(e) }));
  if (r.status === "failed") logger.warn("mail order mail failed", { tag, error: r.error });
}

export async function notifyDrop(o: SellerListOrder, d: MailDrop, campaigns: MailCampaign[], kind: "ready" | "mailed" | "failed", own: boolean) {
  try {
    const zips = o.zips.join(", ");
    const mine = { href: hubLink("/seller-lists?tab=mine"), label: "Open my mailing" };
    const cardRows: [string, string][] = campaigns.map(c => [shortTitle(c.design), `${c.households} cards`]);
    const p = (s: string) => `<p style="color:#333;font-size:15px">${s}</p>`;
    if (kind === "ready") {
      const zelle = config.reelStudio.recipient ?? "";
      const imgs = campaigns
        .map(c => c.lobProofThumbs?.[0])
        .filter(Boolean)
        .slice(0, 4)
        .map(src => `<img src="${esc(src!)}" alt="" style="width:100%;max-width:520px;border-radius:8px;border:1px solid #ebe5da;margin:0 0 10px">`)
        .join("");
      const rows: [string, string][] = [
        ["ZIPs", zips],
        ...cardRows,
        ...(d.listAmount ? [["List", money(d.listAmount)] as [string, string]] : []),
        ["Cards", d.account === "own" ? `${d.cards}, billed by Lob to your account` : `${d.cards} × ${money(CARD_PRICE)} = ${money(d.cardAmount)}${d.copies ? ` (incl. ${d.copies === 1 ? "1 copy" : `${d.copies} copies`} mailed to you)` : ""}`],
        ...(d.amount ? [["Total", money(d.amount)], ["Zelle memo", d.code]] as [string, string][] : []),
      ];
      const go = d.account === "own" && (d.amount <= 0 || (o.payment?.code === d.code && ["confirmed", "waived"].includes(o.payment.status)));
      const how = go
        ? "They go out from your own Lob account, and Lob bills you for them. Tap “Mail it now” in the Hub when you're ready."
        : d.account === "own"
        ? `First Zelle <b>${money(d.amount)}</b> for the list${zelle ? ` to <b>${esc(zelle)}</b>` : ""} with memo <b>${esc(d.code)}</b> and tap “I sent it” in the Hub. Then you mail the cards from your own Lob account.`
        : own
        ? "Tap “Mail it now” in the Hub when you're ready."
        : `To mail them, Zelle <b>${money(d.amount)}</b>${zelle ? ` to <b>${esc(zelle)}</b>` : ""} with memo <b>${esc(d.code)}</b>, then tap “I sent it” in the Hub. Lob prints and mails them as soon as the payment is confirmed.`;
      await send(
        o.agentEmail,
        `Your ${d.cards} postcards are ready${d.n > 1 ? ` (card ${d.n})` : ""}${go ? "" : `: ${money(d.amount)} to ${d.account === "own" ? "pay for the list" : "mail"}`}`,
        d.n > 1 ? `Card ${d.n} for ZIP ${zips} is ready` : "Your postcards are ready",
        p(`${d.n > 1 ? "The next card in your series is built for the same homes (minus anyone who replied). " : ""}Each home gets its own card with your photo and its own QR code. ${how}`) + imgs,
        rows,
        mine,
        "mail-order:ready",
      );
      await pushToEmail(o.agentEmail, { title: "Your postcards are ready", body: `${d.cards} cards${go ? "" : ` · ${money(d.amount)}`} · ZIP ${zips}`, url: "/seller-lists?tab=mine" }, "orders").catch(() => null);
      return;
    }
    const test = campaigns.some(c => c.lobMode !== "live");
    const to = [...new Set([o.agentEmail, ...(await paymentPeople())])];
    if (kind === "mailed") {
      const rows: [string, string][] = [
        ["ZIPs", zips],
        ...cardRows,
        ["Accepted by Lob", String(d.sent ?? 0)],
        ["Refused (not charged)", String(d.refused ?? 0)],
        ["Expected in mailboxes", d.expected ? day(d.expected) : "—"],
      ];
      const title = test ? `Test run done: card ${d.n} for ZIP ${zips}` : `Your postcards are on their way (card ${d.n})`;
      const body = p(
        `${test ? "Test mode: Lob rendered the cards but printed and mailed nothing." : `Lob accepted ${d.sent ?? 0} cards. They print within 1–2 business days and go out by USPS Marketing Mail.`} Scans and replies show up in the Hub, and replies land in your Hub inbox. Call within the hour.`,
      );
      for (const t of to) await send(t, `${test ? "Test" : "Mailed"} · ${o.agentName} · ${d.sent ?? 0} cards · ZIP ${zips}`, title, body, rows, mine, "mail-order:mailed");
      return;
    }
    const body = p(
      `${esc(d.error ?? "Something went wrong.")} ${(d.sent ?? 0) ? `${d.sent} cards were already accepted and will mail.` : "Nothing was mailed and nobody was charged for unmailed cards."} ${d.account === "own" ? "You" : "Staff"} can tap Retry in the Hub once it's fixed.`,
    );
    for (const t of to)
      await send(t, `Mailing stopped · ${o.agentName} · ${o.code}`, `Mailing stopped: card ${d.n} for ZIP ${zips}`, body, [["Agent", o.agentName], ["Order", o.code], ...cardRows], { href: hubLink("/seller-lists?tab=orders"), label: "Open orders" }, "mail-order:failed");
  } catch (e) {
    logger.warn("mail order notify failed", { kind, orderId: o.id, error: String(e) });
  }
}

export async function notifyCampaign(campaignId: string, reason: string) {
  const { getCampaign } = await import("./mailer.repository.js");
  const c = await getCampaign(campaignId);
  if (!c || (reason === "print" ? c.status !== "print_requested" : c.lobStatus !== "requested")) return;
  const print = reason === "print";
  const title = print ? "Postcard print request" : "Postcard mailing payment requested";
  const rows: [string, string][] = [["Mailing", c.name], ["Agent", c.agentName], ["Homes", String(c.households)]];
  if (print && c.note) rows.push(["Office note", c.note]);
  if (!print && c.lobMemo) rows.push(["Payment memo", c.lobMemo]);
  const recipients = await (print ? listStaffEmails() : paymentPeople());
  await Promise.all(recipients.map(to => send(to, title, title, "", rows, { href: hubLink(`/mailers?open=${c.id}`), label: "Open mailing" }, "mail.campaign-notify")));
}
