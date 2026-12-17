import { config } from "../../config/index.js";
import { type Block, callWithToken } from "../slack/slack.client.js";
import type { SendResult } from "./morning-report.slack.js";

type Member = { id: string; deleted?: boolean; is_bot?: boolean; profile?: { email?: string } };

// The normal bot and its other workspaces must never handle a report DM. Preferred: the report app's own bot
// token (xoxb-, SLACK_REPORT_BOT_TOKEN): DMs come from the app, so everyone, the installer included, gets a
// notification. Fallback: a user token (xoxp-) whose DMs come from that person, checked against SLACK_REPORT_EMAIL.
export async function reportingSender(token = config.slack.reportToken, email = config.slack.reportEmail, api = callWithToken) {
  const bot = Boolean(token?.startsWith("xoxb-"));
  if (!token || (!bot && !(email && token.startsWith("xoxp-")))) {
    throw new Error("Set SLACK_REPORT_BOT_TOKEN (the report app's bot token), or SLACK_REPORT_EMAIL and SLACK_REPORT_USER_TOKEN.");
  }
  const auth = await api<{ user_id: string; team_id: string }>(token, "auth.test", {});
  if (!auth.ok || !auth.user_id || !auth.team_id) throw new Error(`Slack sender authentication failed: ${auth.error ?? "invalid account"}`);
  const ids = new Map<string, string>();
  let cursor = "";
  do {
    const page = await api<{ members: Member[]; response_metadata?: { next_cursor?: string } }>(
      token, "users.list", { limit: "200", ...(cursor ? { cursor } : {}) }, true,
    );
    if (!page.ok) throw new Error(`Slack directory unavailable: ${page.error}`);
    for (const m of page.members) {
      const address = m.profile?.email?.toLowerCase();
      if (address && !m.deleted && !m.is_bot) ids.set(address, m.id);
    }
    cursor = page.response_metadata?.next_cursor ?? "";
  } while (cursor);
  if (!bot && ids.get(email!.toLowerCase()) !== auth.user_id) throw new Error("Slack user token does not match SLACK_REPORT_EMAIL. Check the account and email scope.");
  return {
    team: auth.team_id,
    bot,
    matches: (to: string) => ids.has(to.toLowerCase()),
    async send(to: string, text: string, blocks: Block[]): Promise<SendResult> {
      const user = ids.get(to.toLowerCase());
      if (!user) return { ok: false, reason: "users_not_found" };
      const im = await api<{ channel: { id: string } }>(token, "conversations.open", { users: user });
      if (!im.ok || !im.channel?.id) return { ok: false, reason: im.error ?? "no_channel" };
      const result = await api(token, "chat.postMessage", { channel: im.channel.id, text, blocks, unfurl_links: false, unfurl_media: false });
      return result.ok ? { ok: true } : { ok: false, reason: result.error ?? "post_failed" };
    },
  };
}
