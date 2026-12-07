// Emails and phone pushes for seller lists (agent: ready / bill / payment not found / failed; payment
// confirmers: a Zelle to check, a free first list, a failed list).
import { config } from "../../config/index.js";
import { esc, hubLink, shell, table, textTable } from "../../integrations/email/layout.js";
import { sendMail } from "../../integrations/email/mailer.js";
import { logger } from "../../utils/logger.js";
import { pushToEmail } from "../announcements/announcement.service.js";
import { listStaffEmails } from "../users/user.service.js";
import type { SellerListOrder } from "./seller-list.model.js";

export const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
export const areaOf = (o: Pick<SellerListOrder, "zips" | "buildings">) =>
  o.buildings?.length ? (o.buildings.length === 1 ? o.buildings[0]!.address : `${o.buildings.length} buildings`) : `ZIP ${o.zips.join(", ")}`;

/** Who hears about payments: REEL_PAYMENT_ALERT_EMAIL, else the payment confirmers, else staff. */
async function paymentPeople(): Promise<string[]> {
  if (config.reelStudio.alertEmail) return [config.reelStudio.alertEmail];
  if (config.reelStudio.confirmers.length) return config.reelStudio.confirmers;
  return listStaffEmails();
}

async function mail(to: string, subject: string, title: string, body: string, rows: [string, string][], cta: { href: string; label: string }, tag: string) {
  const r = await sendMail({
    to,
    subject,
    html: shell(title, `<p style="color:#333;font-size:15px">${body}</p>${rows.length ? table(rows) : ""}`, cta),
    text: `${title}\n\n${body.replace(/<[^>]+>/g, "")}\n${rows.length ? `\n${textTable(rows)}\n` : ""}\n${cta.label}: ${cta.href}`,
    tag,
  }).catch(e => ({ status: "failed" as const, error: String(e) }));
  if (r.status === "failed") logger.warn("seller list mail failed", { tag, error: r.error });
}

const push = (email: string, title: string, body: string, url: string) => pushToEmail(email, { title, body, url }, "orders").catch(() => null);

export type NotifyKind = "free" | "delivered" | "billed" | "sent" | "rejected" | "failed";

export async function notify(o: SellerListOrder, kind: NotifyKind) {
  const area = areaOf(o);
  const p = o.payment;
  const mine = { href: hubLink("/seller-lists?tab=mine"), label: "Open my lists" };
  const orders = { href: hubLink("/seller-lists?tab=orders"), label: "Open all orders" };
  try {
    if (kind === "free") {
      for (const to of await paymentPeople()) await push(to, `Free first seller list: ${o.agentName}`, `${area} · in line, no charge`, "/seller-lists?tab=orders");
    } else if (kind === "delivered") {
      await mail(
        o.agentEmail,
        `Your seller list for ${area} is ready`,
        "Your seller list is ready",
        `${o.homes ?? 0} homeowners, ranked by how likely they are to sell, each with a suggested postcard. Open it in the Hub to download it.`,
        [],
        mine,
        "seller-list:delivered",
      );
      await push(o.agentEmail, "Your seller list is ready", `${area} · ${o.homes ?? 0} homes`, "/seller-lists?tab=mine");
    } else if (kind === "billed" && p) {
      const zelle = config.reelStudio.recipient ?? "";
      await mail(
        o.agentEmail,
        `Your seller list ${p.code}: ${money(p.amount)} by Zelle`,
        `${money(p.amount)} for your seller list`,
        `Send it by Zelle${zelle ? ` to <b>${esc(zelle)}</b>` : ""} with memo <b>${esc(p.code)}</b>, then tap "I sent it" in the Hub. Your next list unlocks once it's paid.`,
        [["List", area], ["Homes", String(o.homes ?? 0)], ["Amount", money(p.amount)], ["Memo", p.code]],
        mine,
        "seller-list:billed",
      );
    } else if (kind === "sent" && p) {
      for (const to of await paymentPeople()) {
        await mail(
          to,
          `Zelle to confirm: ${money(p.amount)} from ${o.agentName} (${p.code})`,
          `${esc(o.agentName)} says they sent ${money(p.amount)}`,
          `Check your Zelle for memo <b>${esc(p.code)}</b>, then tap Received in the Hub.`,
          [["Agent", o.agentName], ["List", area], ["Amount", money(p.amount)], ["Memo", p.code]],
          orders,
          "seller-list:sent",
        );
        await push(to, `Zelle to confirm: ${money(p.amount)}`, `${o.agentName} · seller list ${p.code}`, "/seller-lists?tab=orders");
      }
    } else if (kind === "rejected" && p) {
      await mail(o.agentEmail, `We couldn't find your Zelle yet (${p.code})`, "Payment not found yet", esc(p.note ?? ""), [], mine, "seller-list:rejected");
    } else if (kind === "failed") {
      await mail(
        o.agentEmail,
        "We couldn't build your seller list",
        "Your list didn't go through",
        `${esc(o.statusNote ?? "")} There's no charge. Try again later, or ask ops.`,
        [],
        mine,
        "seller-list:failed",
      );
      for (const to of await paymentPeople())
        await mail(to, `Seller list ${o.code} failed (${o.agentName})`, "A seller list failed", esc(o.statusNote ?? ""), [["Agent", o.agentName], ["List", area], ["Code", o.code]], orders, "seller-list:failed-ops");
    }
  } catch (e) {
    logger.warn("seller list notify failed", { kind, id: o.id, error: String(e) });
  }
}
