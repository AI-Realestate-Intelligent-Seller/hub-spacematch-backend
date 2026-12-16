// "Add to Slack": an admin connects a Slack workspace from admin Settings (Slack's OAuth v2), no tokens to copy.
//
//   1. connectUrl: Slack's approval page, with our Client ID, the bot's permissions and a signed `state`
//      (this admin, 10 minutes), so the callback can't be forged or replayed by someone else.
//   2. Slack sends the admin back to /slack-connect/callback with a one-time code; the backend trades it (with the
//      Client Secret) for the workspace's bot token and saves it sealed in slack_workspaces.
//   3. Everyone in that workspace whose Slack email is a Hub account gets a welcome DM (what to ask the bot).
// The workspace's events then run with its own token (slack.team.ts). Disconnect, or removing the app in Slack,
// deletes the token.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import type { AuthUser } from "../../types/auth.js";
import { badRequest, notFound, serviceUnavailable } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import { users } from "../users/user.model.js";
import * as slack from "./slack.client.js";
import { slackWorkspaces } from "./slack.model.js";
import { forgetTeam, sealToken, withTeam } from "./slack.team.js";

/** What the bot needs: mentions and DMs to it, replies in its threads, posting, people's emails (to match Hub
 *  accounts), screenshots posted to it. Keep in step with docs/slack-app-manifest.yml. */
export const BOT_SCOPES = [
  "app_mentions:read", "chat:write", "im:history", "im:read", "im:write",
  "channels:read", "channels:join", "channels:history", "groups:history", "users:read", "users:read.email", "files:read", "files:write", "reactions:write",
];
const STATE_TTL_MS = 10 * 60_000;
const MAX_MEMBERS = 2000;
const MAX_WELCOMES = 150;
const WELCOME_BUDGET_MS = 90_000;

const db = () => getOrm();
const redirectUri = () => config.slack.redirectUri ?? `${config.appUrl}/api/v1/slack-connect/callback`;
const settingsPage = (result: Record<string, string>) => `${config.appUrl}/admin-panel/settings?${new URLSearchParams(result)}#slack`;

export function signState(userId: string) {
  const payload = Buffer.from(JSON.stringify({ u: userId, e: Date.now() + STATE_TTL_MS, n: randomBytes(12).toString("base64url") })).toString("base64url");
  return `${payload}.${createHmac("sha256", config.auth.secret!).update(`slack-connect:v1:${payload}`).digest("base64url")}`;
}

/** The admin id a valid, unexpired state was signed for (else null). */
export function stateUser(state: unknown, now = Date.now()): string | null {
  if (typeof state !== "string" || !config.auth.secret) return null;
  const [payload, mac] = state.split(".");
  if (!payload || !mac) return null;
  const want = Buffer.from(createHmac("sha256", config.auth.secret).update(`slack-connect:v1:${payload}`).digest("base64url"));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const s = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { u?: string; e?: number };
    return typeof s.u === "string" && typeof s.e === "number" && s.e > now ? s.u : null;
  } catch {
    return null;
  }
}

export function checkState(state: unknown, userId: string, now = Date.now()) {
  return stateUser(state, now) === userId;
}

/** GET /slack-connect/connect → Slack's "Allow" page for this admin. */
export function connectUrl(actor: AuthUser) {
  if (!config.slack.canInstall) {
    throw serviceUnavailable("Add to Slack isn't set up: set SLACK_CLIENT_ID, SLACK_CLIENT_SECRET and SLACK_SIGNING_SECRET on the backend.");
  }
  const q = new URLSearchParams({ client_id: config.slack.clientId!, scope: BOT_SCOPES.join(","), redirect_uri: redirectUri(), state: signState(actor.id) });
  return { url: `https://slack.com/oauth/v2/authorize?${q}` };
}

type Exchange = { ok: boolean; error?: string; access_token?: string; token_type?: string; scope?: string; bot_user_id?: string; team?: { id?: string; name?: string } };

/** GET /slack-connect/callback: Slack sends the admin back here. Returns where the browser goes next (Settings).
 *  No sign-in cookie needed: the callback may be on another address (API domain, ngrok) than the Hub page. The signed,
 *  10-minute state says which admin started it, and that person must still be an active admin. */
export async function handleCallback(query: Record<string, unknown>): Promise<string> {
  if (query.error) return settingsPage({ slack: query.error === "access_denied" ? "cancelled" : "error" });
  const userId = stateUser(query.state);
  const [actor] = userId ? await db().select({ id: users.id, email: users.email, role: users.role, status: users.status }).from(users).where(eq(users.id, userId)).limit(1) : [];
  if (!actor || actor.role !== "admin" || actor.status !== "active") return settingsPage({ slack: "expired" });
  if (typeof query.code !== "string" || !config.slack.canInstall) return settingsPage({ slack: "error" });

  let got: Exchange;
  try {
    const res = await fetch("https://slack.com/api/oauth.v2.access", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: config.slack.clientId!, client_secret: config.slack.clientSecret!, code: query.code, redirect_uri: redirectUri() }),
      signal: AbortSignal.timeout(10_000),
    });
    got = (await res.json()) as Exchange;
  } catch (e) {
    logger.warn("slack connect: exchange unreachable", { error: String(e).slice(0, 200) });
    return settingsPage({ slack: "error" });
  }
  const teamId = got.team?.id;
  if (!got.ok || !got.access_token || got.token_type !== "bot" || !teamId) {
    logger.warn("slack connect: exchange refused", { error: got.error });
    return settingsPage({ slack: "error" });
  }

  const row = {
    teamName: got.team?.name?.slice(0, 200) || teamId, botToken: sealToken(got.access_token), botUserId: got.bot_user_id ?? null,
    scopes: got.scope ?? "", installedBy: actor.email, updatedAt: new Date(),
  };
  await db().insert(slackWorkspaces).values({ teamId, ...row }).onConflictDoUpdate({ target: slackWorkspaces.teamId, set: row });
  forgetTeam(teamId);
  logger.info("slack connect: workspace connected", { team: teamId, by: actor.email });

  const welcomed = await welcome(teamId).catch(e => {
    logger.warn("slack connect: welcome DMs failed", { team: teamId, error: String(e).slice(0, 200) });
    return null;
  });
  if (welcomed) await db().update(slackWorkspaces).set({ welcomed: String(welcomed.sent) }).where(eq(slackWorkspaces.teamId, teamId));
  return settingsPage({ slack: "connected", team: row.teamName, welcomed: String(welcomed?.sent ?? 0) });
}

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
    canConnect: config.slack.canInstall,
    redirectUri: redirectUri(),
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
