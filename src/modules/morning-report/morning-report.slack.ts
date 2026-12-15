// The Morning report in Slack: the DM's text/blocks, and who still needs it (pure; sending is passed in).
import type { Block } from "../slack/slack.client.js";
import type { MorningReport, SlackDelivery } from "./morning-report.types.js";

import { insights } from "./morning-report.insights.js";

const MAX = 5;
const QUIET = "Quiet night: nothing new since yesterday morning.";
const FIELD: Record<string, string> = { price: "Price", status: "Status", liveDate: "Live date", mlsNumber: "MLS #" };

const dayLabel = (date: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(`${date}T12:00:00Z`));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const md = (text: string): Block => ({ type: "section", text: { type: "mrkdwn", text } });

function section(title: string, lines: string[]): Block[] {
  if (!lines.length) return [];
  const shown = lines.slice(0, MAX).map(l => `• ${l.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").slice(0, 500)}`);
  if (lines.length > MAX) shown.push(`_+${lines.length - MAX} more_`);
  return [md(`*${title}*\n${shown.join("\n")}`)];
}

export function slackMessage(r: MorningReport, url: string, buttonLabel = "Open full report"): { text: string; blocks: Block[] } {
  const c = r.counts;
  const quiet = c.newLeads + c.newListings + c.listingChanges + c.activity + c.needsAttention === 0;
  const header: Block = { type: "header", text: { type: "plain_text", text: `Morning report · ${dayLabel(r.date)}` } };
  const button: Block = {
    type: "actions",
    elements: [{ type: "button", text: { type: "plain_text", text: buttonLabel }, url, style: "primary" }],
  };
  if (quiet) return { text: QUIET, blocks: [header, md(QUIET), button] };

  const summary = [
    plural(c.newLeads, "new lead"), plural(c.newListings, "new listing"), plural(c.listingChanges, "listing change"),
    plural(c.activity, "listing event"), `${c.needsAttention} need attention`,
  ].join(" · ");
  const info = insights(r);
  const bars = (rows: typeof info.sources) => rows.map(({ label, count }) =>
    `${"▰".repeat(Math.max(1, Math.round(10 * count / rows[0]!.count)))} ${count}  ${label}`);
  const blocks: Block[] = [
    header,
    ...section("24-hour overview", bars(info.overview.filter(row => row.count > 0))),
    ...section("Decisions for today", info.decisions.map(d => `${d.detail} — ${d.question}`)),
    ...section(`Lead sources · ${info.urgent} need follow-up`, bars(info.sources)),
    ...section(`Listing activity · ${plural(info.properties, "property", "properties")}`, bars(info.activity)),
    ...section(":warning: Needs attention", r.needsAttention.map(n => `${n.label}: ${n.reason}`)),
    ...section("New leads", r.newLeads.map(l => `${l.urgent ? ":red_circle: " : ""}${l.name} (${l.source}${l.agentName ? `, ${l.agentName}` : ""}): ${l.status}`)),
    ...section("New listings", r.newListings.map(l => `${l.address}, ${l.agentName}${l.price ? `, ${l.price}` : ""} (${l.status})`)),
    ...section("Listing changes", r.listingChanges.map(x => `${x.address}: ${FIELD[x.field] ?? x.field} ${x.from ?? "—"} → ${x.to ?? "—"}`)),
    ...section("Listing events", r.activity.map(a => `${a.address}: ${a.title}`)),
    button,
  ];
  return { text: `Morning report: ${summary}`, blocks };
}

export type SendResult = { ok: true } | { ok: false; reason: string };
/** Slack answers meaning "this person can't get a DM": recorded as skipped, not retried. */
const SKIP = new Set(["not_configured", "users_not_found", "missing_scope", "user_not_found", "account_inactive"]);

export type Delivery = {
  /** Atomically marks the email "sending" unless it was already sent, skipped or is being sent; false = leave it. */
  claim: (email: string) => Promise<boolean>;
  send: (email: string) => Promise<SendResult>;
  /** Saves one person's result right away (a crash later can't make us DM them again). */
  record: (email: string, d: SlackDelivery) => Promise<void>;
};

/** DMs everyone who can be claimed; a failed send is tried again on the next run. Returns this run's results. */
export async function deliverSlack(emails: string[], d: Delivery): Promise<Record<string, SlackDelivery>> {
  const out: Record<string, SlackDelivery> = {};
  for (const email of emails) {
    if (!(await d.claim(email))) continue;
    const r = await d.send(email).catch(e => ({ ok: false as const, reason: String(e).slice(0, 100) }));
    const at = new Date().toISOString();
    out[email] = r.ok ? { state: "sent", at } : { state: SKIP.has(r.reason) ? "skipped" : "failed", at, reason: r.reason };
    await d.record(email, out[email]);
  }
  return out;
}
