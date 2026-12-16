import { callWithToken } from "./slack.client.js";
import { currentToken, withTeam } from "./slack.team.js";

type Channel = {
  id: string; is_channel?: boolean; is_private?: boolean; is_archived?: boolean;
  is_member?: boolean; is_ext_shared?: boolean; is_pending_ext_shared?: boolean;
  pending_connected_team_ids?: string[];
};

export function eligible(c: Channel) {
  return /^C[A-Z0-9]+$/.test(c.id) && c.is_channel === true && c.is_private === false &&
    c.is_archived === false && !c.is_member && c.is_ext_shared === false &&
    c.is_pending_ext_shared === false && !c.pending_connected_team_ids?.length;
}

// currentToken can fall back to the manual installation. Verify and pin the exact token before use.
async function verifiedToken(team: string, lookup: typeof currentToken) {
  const token = await withTeam(team, lookup);
  if (!token) throw new Error("No Slack installation");
  const auth = await callWithToken<{ team_id: string }>(token, "auth.test", {});
  if (!auth.ok || auth.team_id !== team) throw new Error("Slack workspace verification failed");
  return token;
}

async function join(token: string, id: string) {
  const result = await callWithToken(token, "conversations.join", { channel: id });
  if (!result.ok && result.error !== "already_in_channel") throw new Error(result.error ?? "Join failed");
}

// channel_created only carries a partial channel object. Check current visibility before joining.
export async function channelCreated(team: string, id: string, lookup = currentToken) {
  if (!/^T[A-Z0-9]+$/.test(team) || !/^C[A-Z0-9]+$/.test(id)) return;
  const token = await verifiedToken(team, lookup);
  await joinIfEligible(token, id);
}

async function joinIfEligible(token: string, id: string) {
  const info = await callWithToken<{ channel: Channel }>(token, "conversations.info", { channel: id }, true);
  if (!info.ok || info.channel?.id !== id) throw new Error(info.error ?? "Invalid channel");
  if (eligible(info.channel)) await join(token, id);
}

export async function syncChannels(team: string, apply: boolean, lookup = currentToken) {
  const token = await verifiedToken(team, lookup);
  let cursor = "";
  const ids: string[] = [];
  do {
    const page = await callWithToken<{ channels: Channel[]; response_metadata?: { next_cursor?: string } }>(
      token, "conversations.list", { types: "public_channel", exclude_archived: "true", limit: "200", ...(cursor ? { cursor } : {}) }, true);
    if (!page.ok) throw new Error(page.error ?? "Channel listing failed");
    ids.push(...page.channels.filter(eligible).map(c => c.id));
    cursor = page.response_metadata?.next_cursor ?? "";
  } while (cursor);
  if (apply) {
    for (const id of ids) {
      // Recheck visibility after pagination and pace requests for large workspaces.
      await joinIfEligible(token, id);
      await new Promise(done => setTimeout(done, 1300));
    }
  }
  return ids;
}
