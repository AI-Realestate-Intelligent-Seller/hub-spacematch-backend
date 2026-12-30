// Seller Launch Portal emails (was convex/listingMail.ts): feedback-to-review alert, "seller approved
// the plan", Monday numbers reminder (agents), Tuesday nudge (ops), Monday weekly report (sellers).
import { esc, hubLink, shell, table, textTable } from "../../integrations/email/layout.js";
import { notify } from "../notifications/notification.service.js";
import { sendMail } from "../../integrations/email/mailer.js";

/** To the listing agent: ShowingTime feedback is waiting for review (hidden from the seller until published). */
export async function mailFeedbackToReview(l: { id: string; address: string; agentEmail: string }, pending: number) {
  const title = "New showing feedback to review";
  const line = `ShowingTime feedback came in for ${l.address}. It stays hidden from your seller until you tap Publish.`;
  await sendMail({
    to: l.agentEmail,
    subject: `New showing feedback · ${l.address}`,
    html: shell(title, `<p style="font-size:15px;color:#333">${esc(line)}</p><p style="font-size:14px;color:#6b665d">${pending} item(s) waiting.</p>`, { href: hubLink(`/listings/${l.id}`), label: "Review feedback" }),
    text: `${title}\n\n${line}\n${pending} item(s) waiting.\n\nReview feedback: ${hubLink(`/listings/${l.id}`)}`,
    tag: "listing:feedback-to-review",
  });
  await notify(l.agentEmail, "listings", { title: `New showing feedback: ${l.address}`, body: `${pending} item(s) to review before your seller sees them.`, url: `/listings/${l.id}` });
}

/** To the listing agent: the seller tapped "Approve plan". */
export async function mailPlanApproved(l: { id: string; address: string; agentEmail: string }, titles: string[]) {
  const title = "Your seller approved the plan";
  await sendMail({
    to: l.agentEmail,
    subject: `Seller approved the plan · ${l.address}`,
    html: shell(
      title,
      `<p style="font-size:15px;color:#333">The seller for <b>${esc(l.address)}</b> approved what we'd do next:</p><ul style="font-size:15px;color:#333">${titles.map(t => `<li>${esc(t)}</li>`).join("")}</ul>`,
      { href: hubLink(`/listings/${l.id}`), label: "Open the listing" },
    ),
    text: `${title}\n\nThe seller for ${l.address} approved what we'd do next:\n${titles.map(t => `- ${t}`).join("\n")}\n\nOpen the listing: ${hubLink(`/listings/${l.id}`)}`,
    tag: "listing:plan-approved",
  });
  await notify(l.agentEmail, "listings", { title: `Seller approved the plan: ${l.address}`, body: titles.join(" · ").slice(0, 170), url: `/listings/${l.id}` });
}

/** To an agent someone put on a listing team (co-listing agent, or the new listing agent). */
export async function mailAddedToListing(l: { id: string; address: string }, email: string, byName: string) {
  const title = "You're on a listing team";
  const line = `${byName} added you to the listing team for ${l.address}. It now shows under your Listings in the Hub: launch steps, seller page, showings, feedback, ads and the CMA.`;
  await sendMail({
    to: email,
    subject: `You're co-listing ${l.address}`,
    html: shell(title, `<p style="font-size:15px;color:#333">${esc(line)}</p>`, { href: hubLink(`/listings/${l.id}`), label: "Open the listing" }),
    text: `${title}\n\n${line}\n\nOpen the listing: ${hubLink(`/listings/${l.id}`)}`,
    tag: "listing:added-to-team",
  });
  await notify(email, "listings", { title: `You're co-listing ${l.address}`, body: `${byName} added you to the listing team.`, url: `/listings/${l.id}` });
}

export type DigestRow = {
  id: string;
  address: string;
  agentEmail: string;
  agentName: string;
  sellerName: string;
  sellerEmail: string | null;
  weeklyEmail: boolean;
  token: string;
  hasThisWeek: boolean;
  showings7: number;
  feedback7: number;
  stepsDone: number;
  stepsTotal: number;
  last: { zillowViews: number | null; zillowSaves: number | null; zillowEstimated?: boolean; mlsSaved: number | null; mlsMaybe: number | null; mlsNotInterested: number | null; adViews: number | null } | null;
  /** Homes.com totals so far and its current tag. */
  homes: { views: number | null; favorites: number | null } | null;
  homesTag: string | null;
  /** Latest agent-published CMA (never drafts). */
  cma?: {
    estimatedValue: number | null;
    range: { low: number; high: number } | null;
    recommendedListPrice: number | null;
    pricingRecommendation: string | null;
    publishedAt: Date;
    changePct: number | null;
    newSales: number | null;
  } | null;
};

const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

/** "Market & pricing" rows for the weekly seller email (published CMA only). */
function cmaRows(c: NonNullable<DigestRow["cma"]>): [string, string][] {
  const rows: [string, string][] = [];
  if (c.estimatedValue) rows.push(["Market value (agent CMA)", usd(c.estimatedValue)]);
  if (c.range) rows.push(["Recommended price range", `${usd(c.range.low)} – ${usd(c.range.high)}`]);
  if (c.recommendedListPrice) rows.push(["Recommended list price", usd(c.recommendedListPrice)]);
  if (c.changePct != null) rows.push(["Change since the previous analysis", `${c.changePct > 0 ? "+" : ""}${c.changePct.toFixed(1)}%`]);
  if (c.newSales) rows.push(["New comparable sales", String(c.newSales)]);
  rows.push(["Analysis published", c.publishedAt.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })]);
  return rows;
}

/** Monday morning: each agent with live listings missing this week's numbers. */
export async function mailMondayReminders(rows: DigestRow[]) {
  const byAgent = new Map<string, DigestRow[]>();
  for (const r of rows.filter(x => !x.hasThisWeek)) byAgent.set(r.agentEmail, [...(byAgent.get(r.agentEmail) ?? []), r]);
  const line = "Your sellers see these on their launch page. Open each listing and fill in Zillow views/saves and MLS saved / maybe / not interested.";
  for (const [email, ls] of byAgent) {
    const items = ls.map(l => `<li style="margin:6px 0"><a href="${esc(hubLink(`/listings/${l.id}`))}" style="color:#9C7434;font-weight:700">${esc(l.address)}</a></li>`).join("");
    await sendMail({
      to: email,
      subject: "30 seconds: this week's listing numbers",
      html: shell("Update your sellers' numbers", `<p style="font-size:15px;color:#333">${esc(line)}</p><ul style="padding-left:18px">${items}</ul>`, { href: hubLink("/listings"), label: "Open my listings" }),
      text: `Update your sellers' numbers\n\n${line}\n\n${ls.map(l => `- ${l.address}: ${hubLink(`/listings/${l.id}`)}`).join("\n")}`,
      tag: "listing:monday-reminder",
    });
  }
  return { agents: byAgent.size };
}

/** Tuesday morning: ops get the list of live listings still missing this week's numbers. */
export async function mailTuesdayNudge(rows: DigestRow[], ops: string[]) {
  const missing = rows.filter(x => !x.hasThisWeek);
  if (!missing.length || !ops.length) return { missing: missing.length };
  const list: [string, string][] = missing.map(r => [r.agentName, r.address]);
  for (const to of ops) {
    await sendMail({
      to,
      subject: `${missing.length} listing(s) still missing weekly numbers`,
      html: shell("Weekly numbers still missing", table(list), { href: hubLink("/listings"), label: "Open listings" }),
      text: `Weekly numbers still missing\n\n${textTable(list)}\n\nOpen listings: ${hubLink("/listings")}`,
      tag: "listing:tuesday-nudge",
    });
  }
  return { missing: missing.length };
}

/** Monday evening: the weekly report to sellers who have it switched on. */
export async function mailSellerWeekly(rows: DigestRow[]) {
  const send = rows.filter(r => r.weeklyEmail && r.sellerEmail);
  for (const r of send) {
    const n = r.last;
    const stats: [string, string][] = [
      ["Launch steps complete", `${r.stepsDone} of ${r.stepsTotal}`],
      ["Showings (last 7 days)", String(r.showings7)],
      ["New buyer feedback", String(r.feedback7)],
      ...(n && (n.zillowViews != null || n.zillowSaves != null) ? [[`Zillow views / saves${n.zillowEstimated ? " (estimated)" : ""}`, `${n.zillowEstimated ? "≈" : ""}${n.zillowViews ?? "–"} / ${n.zillowEstimated ? "≈" : ""}${n.zillowSaves ?? "–"}`] as [string, string]] : []),
      ...(r.homes ? [["Homes.com views / favorites (total)", `${r.homes.views?.toLocaleString("en-US") ?? "–"} / ${r.homes.favorites?.toLocaleString("en-US") ?? "–"}`] as [string, string]] : []),
      ...(r.homesTag ? [["Homes.com", `Tagged a ${r.homesTag}`] as [string, string]] : []),
      ...(n && (n.mlsSaved != null || n.mlsMaybe != null) ? [["MLS buyers: saved / maybe / not", `${n.mlsSaved ?? 0} / ${n.mlsMaybe ?? 0} / ${n.mlsNotInterested ?? 0}`] as [string, string]] : []),
      ...(n?.adViews != null ? [["Ad views", String(n.adViews)] as [string, string]] : []),
    ];
    const first = r.sellerName.split(/\s+/)[0] ?? r.sellerName;
    const line = `Hi ${first}, here's how ${r.address} did this week. Your live page has the full timeline and buyer feedback.`;
    const link = hubLink(`/s/${r.token}`);
    const market = r.cma ? cmaRows(r.cma) : [];
    const rec = r.cma?.pricingRecommendation ? r.cma.pricingRecommendation.slice(0, 600) : "";
    const marketHtml = market.length
      ? `<h3 style="font-family:Georgia,serif;font-size:17px;margin:18px 0 0">Market &amp; pricing</h3>${table(market)}${rec ? `<p style="font-size:14px;color:#333">${esc(rec)}</p>` : ""}<p style="font-size:13px;margin:6px 0 0"><a href="${esc(`${link}#market`)}" style="color:#9C7434;font-weight:700">See the full market analysis</a></p>`
      : "";
    const marketText = market.length ? `\n\nMarket & pricing\n${textTable(market)}${rec ? `\n${rec}` : ""}\nFull market analysis: ${link}#market` : "";
    await sendMail({
      to: r.sellerEmail!,
      subject: `Weekly report · ${r.address}`,
      html: shell(
        "Your weekly listing report",
        `<p style="font-size:15px;color:#333">${esc(line)}</p>${table(stats)}${marketHtml}<p style="font-size:14px;color:#6b665d;margin-top:14px">Questions? Reply to ${esc(r.agentName)} directly.</p>`,
        { href: link, label: "Open my listing page" },
        "SPACEMATCH",
      ),
      text: `Your weekly listing report\n\n${line}\n\n${textTable(stats)}${marketText}\n\nOpen your listing page: ${link}\nQuestions? Reply to ${r.agentName} directly.`,
      tag: "listing:seller-weekly",
    });
  }
  return { sent: send.length };
}
