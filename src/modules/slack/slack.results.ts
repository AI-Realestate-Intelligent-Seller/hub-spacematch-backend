// "Your CMA / Reel is ready" as a Slack DM, next to the email and the phone notification. Sent by Kohda's bot to the
// person's own DM, in the first workspace with their Hub email. Off: SLACK_RESULTS=off, or the person muted that kind in
// Settings > Notifications. Never throws: a Slack problem can't break (or repeat) the work that finished.
import { config } from "../../config/index.js";
import { logger } from "../../utils/logger.js";
import { type Category, mutedFor } from "../notifications/notification.service.js";
import { type Block, dmByEmail } from "./slack.client.js";

export type ResultNotice = { title: string; body?: string; buttons: { label: string; url: string }[] };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** A Hub page's full address; a full link stays as it is. */
const full = (url: string) => (url.startsWith("/") ? `${config.appUrl}${url}` : url);

/** Pure, tested. */
export function resultBlocks(n: ResultNotice): Block[] {
  return [
    { type: "section", text: { type: "mrkdwn", text: `*${esc(n.title)}*${n.body ? `\n${esc(n.body)}` : ""}`.slice(0, 2900) } },
    { type: "actions", elements: n.buttons.slice(0, 5).map((b, i) => ({
      type: "button", action_id: `kohda_open_result_${i}`, text: { type: "plain_text", text: b.label.slice(0, 75) }, url: full(b.url), ...(i ? {} : { style: "primary" }),
    })) },
  ];
}

export async function dmResult(to: string, category: Category, n: ResultNotice, slack = { dm: dmByEmail, muted: mutedFor }) {
  if (!config.slack.results) return false;
  try {
    const email = to.trim().toLowerCase();
    if ((await slack.muted([email], category)).has(email)) return false;
    const r = await slack.dm(email, n.title, resultBlocks(n));
    if (!r.ok && r.reason !== "users_not_found") logger.warn("slack: result not sent", { category, reason: r.reason });
    return r.ok;
  } catch (e) {
    logger.warn("slack: result not sent", { category, error: String(e).slice(0, 200) });
    return false;
  }
}
