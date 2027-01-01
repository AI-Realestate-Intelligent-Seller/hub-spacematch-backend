// Slack workspaces added to the Hub's old bot: list, welcome again, disconnect. New ones are added to Kohda instead
// (Admin › Kohda, modules/kohda-connect): the Hub no longer has an "Add to Slack" of its own.
// A workspace's events run with its own token (slack.team.ts). Disconnect, or removing the app in Slack, deletes the token.
import { and, eq, inArray } from "drizzle-orm";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { badRequest, notFound } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import { users } from "../users/user.model.js";
import * as slack from "./slack.client.js";
import { slackWorkspaces } from "./slack.model.js";
import { forgetTeam, withTeam } from "./slack.team.js";

const MAX_MEMBERS = 2000;
const MAX_WELCOMES = 150;
const WELCOME_BUDGET_MS = 90_000;

const db = () => getOrm();

type Member = { id: string; deleted?: boolean; is_bot?: boolean; profile?: { email?: string } };

export const welcomeText = (role: string, name: string) =>
  role === "admin"
    ? `Hi ${name}, I'm the Hub's bot, now in this Slack. Mention me (or DM me) with anything:\n• *A change to the Hub:* start with \`feature:\` or \`bug:\`, e.g. "feature: add a phone filter to New Leads". I'll plan it, build it, post a preview, and you approve it right here.\n• *Questions:* "how many new leads today?", "summarize my inbox forms". I answer with your Hub account.\nAdd me to a channel with \`/invite\` to use me there.`
    : `Hi ${name}, I'm the Hub's bot, now in this Slack. DM me or mention me with questions about your listings, leads, inbox and appointments, e.g. "what's on my plate today?". I answer with your own Hub account, and I ask before changing anything.`;

/** A welcome DM to each person in the workspace who has a Hub account (matched by email). */
export async function welcome(teamId: string) {
  return withTeam(teamId, async () => {
    const members: Member[] = [];
    let cursor = "";
    do {
      const page = await slack.call<{ members?: Member[]; response_metadata?: { next_cursor?: string } }>("users.list", { limit: "200", ...(cursor ? { cursor } : {}) }, true);
      if (!page.ok) break;
      members.push(...(page.members ?? []));
      cursor = page.response_metadata?.next_cursor ?? "";
    } while (cursor && members.length < MAX_MEMBERS);

    const bySlack = new Map(members.filter(m => !m.deleted && !m.is_bot && m.profile?.email).map(m => [m.profile!.email!.toLowerCase(), m.id]));
    if (!bySlack.size) return { sent: 0, matched: 0 };
    const hub = await db().select({ email: users.email, name: users.name, role: users.role }).from(users)
      .where(and(inArray(users.email, [...bySlack.keys()]), eq(users.status, "active")));

    const started = Date.now();
    let sent = 0;
    for (const u of hub.slice(0, MAX_WELCOMES)) {
      if (Date.now() - started > WELCOME_BUDGET_MS) break; // the rest can be sent again from Settings
      const im = await slack.call<{ channel?: { id?: string } }>("conversations.open", { users: bySlack.get(u.email)! });
      if (!im.ok || !im.channel?.id) continue;
      const done = await slack.call("chat.postMessage", { channel: im.channel.id, text: welcomeText(u.role, u.name.split(" ")[0] || u.name), unfurl_links: false });
      if (done.ok) sent++;
    }
    return { sent, matched: hub.length };
  });
}

/** POST /slack-connect/workspaces/:team/welcome: send the welcome DMs again (e.g. after inviting more people). */
export async function welcomeAgain(teamId: string) {
  const [row] = await db().select({ teamId: slackWorkspaces.teamId }).from(slackWorkspaces).where(eq(slackWorkspaces.teamId, teamId));
  if (!row) throw notFound("That workspace isn't connected.");
  const r = await welcome(teamId);
  await db().update(slackWorkspaces).set({ welcomed: String(r.sent), updatedAt: new Date() }).where(eq(slackWorkspaces.teamId, teamId));
  return r;
}

let manual: Promise<{ teamId: string; teamName: string } | null> | undefined;
/** The workspace connected by hand (SLACK_BOT_TOKEN), if any. */
function manualWorkspace() {
  if (!config.slack.botToken) return Promise.resolve(null);
  manual ??= withTeam(null, () => slack.call<{ team_id?: string; team?: string }>("auth.test", {}))
    .then(r => (r.ok && r.team_id ? { teamId: r.team_id, teamName: r.team ?? r.team_id } : null));
  return manual.then(m => {
    if (!m) manual = undefined;
    return m;
  });
}

/** GET /slack-connect/workspaces: what's connected (never the tokens). */
export async function list() {
  const rows = await db().select({
    teamId: slackWorkspaces.teamId, teamName: slackWorkspaces.teamName, installedBy: slackWorkspaces.installedBy,
    welcomed: slackWorkspaces.welcomed, createdAt: slackWorkspaces.createdAt,
  }).from(slackWorkspaces).orderBy(slackWorkspaces.createdAt);
  const byHand = await manualWorkspace();
  return {
    workspaces: [
      ...(byHand && !rows.some(r => r.teamId === byHand.teamId) ? [{ ...byHand, installedBy: null, welcomed: null, createdAt: null, byHand: true }] : []),
      ...rows.map(r => ({ ...r, byHand: false })),
    ],
  };
}

/** Disconnect (admin) or the app was removed in Slack: the token is revoked (when asked) and deleted. */
export async function removeWorkspace(teamId: string, opts: { revoke: boolean }) {
  const [row] = await db().select({ teamId: slackWorkspaces.teamId }).from(slackWorkspaces).where(eq(slackWorkspaces.teamId, teamId));
  if (!row) {
    if (opts.revoke) throw notFound("That workspace isn't connected with Add to Slack.");
    return { removed: false };
  }
  if (opts.revoke) await withTeam(teamId, () => slack.call("auth.revoke", {})).catch(() => undefined);
  await db().delete(slackWorkspaces).where(eq(slackWorkspaces.teamId, teamId));
  forgetTeam(teamId);
  logger.info("slack connect: workspace removed", { team: teamId, revoked: opts.revoke });
  return { removed: true };
}

export const teamParam = (v: unknown) => {
  if (typeof v !== "string" || !/^[TE][A-Z0-9]{4,20}$/.test(v)) throw badRequest("Unknown workspace.");
  return v;
};
