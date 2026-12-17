// One-time connect links (see connect-link.model.ts). Made for the signed-in person (Kohda asks for one on their
// behalf); opening it starts that app's Google sign-in as them, in any browser, signed in to the Hub or not.
// Guard rails: never from a shared Slack channel (someone else could open it and connect THEIR account to this
// person), one use, 15 minutes, only the token's hash stored.
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import type { Response } from "express";
import { config } from "../../config/index.js";
import { getOrm } from "../../db/client.js";
import { driveConfigured } from "../../integrations/google/drive.client.js";
import { startGoogle } from "../../integrations/google/google-flow.js";
import type { AuthUser } from "../../types/auth.js";
import { forbidden, serviceUnavailable } from "../../utils/http-error.js";
import { newId } from "../../utils/id.js";
import { logger } from "../../utils/logger.js";
import { calendarGrant } from "../calendar/calendar.service.js";
import { dmByEmail } from "../slack/slack.client.js";
import { withTeam } from "../slack/slack.team.js";
import { findActiveUser } from "../users/user.service.js";
import { type ConnectLink, connectLinks } from "./connect-link.model.js";

export const APPS = ["google-drive", "google-calendar"] as const;
export type LinkApp = (typeof APPS)[number];
const NAMES: Record<LinkApp, string> = { "google-drive": "Google Drive", "google-calendar": "Google Calendar" };
const TTL_MINUTES = 15;
const hash = (token: string) => createHash("sha256").update(`connect-link:${token}`).digest("hex");

/** Where the question came from, as the Slack bridge reports it (slack.chat.ts asUser). */
export type Origin = { channel?: string; slackTeam?: string };

export async function create(actor: AuthUser, app: LinkApp, origin: Origin) {
  if (origin.channel === "slack_channel") {
    throw forbidden(`A connect link can't be made in a shared Slack channel: someone else could open it. Ask Kohda in a direct message, or connect ${NAMES[app]} in the Hub (Settings › App connections).`);
  }
  if (actor.role === "guest") throw forbidden("Guests can't connect apps.");
  if (!driveConfigured()) throw serviceUnavailable("Google sign-in isn't set up on this Hub yet.");
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + TTL_MINUTES * 60_000);
  const fromSlack = origin.channel === "slack_dm";
  await getOrm().insert(connectLinks).values({
    id: newId(), tokenHash: hash(token), userId: actor.id, app, expiresAt,
    fromSlack: fromSlack ? "dm" : null, slackTeam: fromSlack ? origin.slackTeam || null : null,
  });
  return { url: `${config.appUrl}/api/v1/connect-links/${token}`, app: NAMES[app], expiresInMinutes: TTL_MINUTES, singleUse: true };
}

/** GET /connect-links/:token: uses the link up and starts the sign-in, or sends the browser to "expired". */
export async function open(token: string, res: Response) {
  const [link] = /^[\w-]{40,60}$/.test(token)
    ? await getOrm().update(connectLinks).set({ usedAt: new Date() })
      .where(and(eq(connectLinks.tokenHash, hash(token)), isNull(connectLinks.usedAt), gt(connectLinks.expiresAt, new Date())))
      .returning()
    : [];
  const user = link ? await findActiveUser(link.userId) : undefined;
  if (!link || !user) return void res.redirect(`${config.appUrl}/connected?result=expired`);
  const start = { userId: user.id, kind: "agent" as const, back: "/settings?app=connections", link: link.id, loginHint: user.email };
  if (link.app === "google-calendar") startGoogle(res, "calendar", start, calendarGrant());
  else startGoogle(res, "drive", start);
}

/** After the sign-in that a link started: where the browser goes ("connected" page), and a note back in Slack. */
export async function finishLink(linkId: string, result: string): Promise<string> {
  const [link] = await getOrm().select().from(connectLinks).where(eq(connectLinks.id, linkId));
  const app = link?.app ?? "google-drive";
  if (link && result === "connected") await notify(link).catch(e => logger.warn("connect link: Slack note failed", { error: String(e) }));
  return `${config.appUrl}/connected?app=${app}&result=${encodeURIComponent(result)}`;
}

async function notify(link: ConnectLink) {
  if (link.fromSlack !== "dm") return;
  const user = await findActiveUser(link.userId);
  if (!user) return;
  const name = NAMES[link.app];
  const what = link.app === "google-calendar"
    ? "I can now see your calendar and add events (always with a Confirm button), and your Hub appointments and open houses are copied into it."
    : "You can pick files from it in the Hub chat (paperclip › From Google Drive).";
  await withTeam(link.slackTeam, () => dmByEmail(user.email, `:white_check_mark: ${name} is connected. ${what} It's the same connection in the Hub.`));
}
