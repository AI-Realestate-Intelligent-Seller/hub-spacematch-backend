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
import { badRequest, forbidden, HttpError, serviceUnavailable } from "../../utils/http-error.js";
import { newId } from "../../utils/id.js";
import { logger } from "../../utils/logger.js";
import { calendarGrant } from "../calendar/calendar.service.js";
import { connectedGmail, gmailConfigured, startGmail } from "../google-mail/google-mail.routes.js";
import { listingInfoById, manageableListing } from "../listings/listing.service.js";
import { dmByEmail } from "../slack/slack.client.js";
import { withTeam } from "../slack/slack.team.js";
import { findActiveUser } from "../users/user.service.js";
import { type ConnectLink, connectLinks } from "./connect-link.model.js";

export const APPS = ["google-drive", "google-calendar", "google-mail"] as const;
export type LinkApp = (typeof APPS)[number];
const NAMES: Record<LinkApp, string> = { "google-drive": "Google Drive", "google-calendar": "Google Calendar", "google-mail": "Gmail" };
const TTL_MINUTES = 15;
const hash = (token: string) => createHash("sha256").update(`connect-link:${token}`).digest("hex");

/** Where the question came from, as the Slack bridge reports it (slack.chat.ts asUser). */
export type Origin = { channel?: string; slackTeam?: string };

/** Gmail links are for one listing: it must be one they can manage (their own; staff: any). */
async function gmailListing(actor: AuthUser, listingId: string | undefined) {
  if (!listingId) throw badRequest("Say which listing: a Gmail connect link is made for one listing.");
  const refused = forbidden("You can't manage that listing, so I can't make a Gmail connect link for it. Check the listing, or ask its agent or an admin.");
  if (!/^[a-zA-Z0-9_-]{1,120}$/.test(listingId)) throw refused;
  try {
    await manageableListing(actor, listingId);
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) throw refused;
    throw e;
  }
  return listingId;
}

export async function create(actor: AuthUser, app: LinkApp, origin: Origin, listingId?: string) {
  if (origin.channel === "slack_channel") {
    const where = app === "google-mail" ? "use \"Email seller\" on the listing page in the Hub" : `connect ${NAMES[app]} in the Hub (Settings › App connections)`;
    throw forbidden(`A connect link can't be made in a shared Slack channel: someone else could open it. Ask Kohda in a direct message, or ${where}.`);
  }
  if (actor.role === "guest") throw forbidden("Guests can't connect apps.");
  if (!(app === "google-mail" ? gmailConfigured() : driveConfigured())) throw serviceUnavailable("Google sign-in isn't set up on this Hub yet.");
  const listing = app === "google-mail" ? await gmailListing(actor, listingId) : null;
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + TTL_MINUTES * 60_000);
  const fromSlack = origin.channel === "slack_dm";
  await getOrm().insert(connectLinks).values({
    id: newId(), tokenHash: hash(token), userId: actor.id, app, listingId: listing, expiresAt,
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
  if (link.app === "google-mail") {
    if (!link.listingId || !gmailConfigured()) return void res.redirect(`${config.appUrl}/connected?app=google-mail&result=failed`);
    startGmail(res, { userId: user.id, listingId: link.listingId, link: link.id });
  } else if (link.app === "google-calendar") startGoogle(res, "calendar", start, calendarGrant());
  else startGoogle(res, "drive", start);
}

/** After the sign-in that a link started: where the browser goes ("connected" page), and a note back in Slack. */
export async function finishLink(linkId: string, result: string): Promise<string> {
  const [link] = await getOrm().select().from(connectLinks).where(eq(connectLinks.id, linkId));
  const app = link?.app ?? "google-drive";
  if (link && result === "connected") await notify(link).catch(e => logger.warn("connect link: Slack note failed", { error: String(e) }));
  const listing = link?.listingId ? `&listing=${encodeURIComponent(link.listingId)}` : "";
  return `${config.appUrl}/connected?app=${app}&result=${encodeURIComponent(result)}${listing}`;
}

async function notify(link: ConnectLink) {
  if (link.fromSlack !== "dm") return;
  const user = await findActiveUser(link.userId);
  if (!user) return;
  if (link.app === "google-mail") {
    const [email, listing] = await Promise.all([
      connectedGmail(user.id),
      link.listingId ? listingInfoById(link.listingId) : undefined,
    ]);
    const where = listing ? ` for ${listing.address}` : "";
    await withTeam(link.slackTeam, () => dmByEmail(user.email, `:white_check_mark: Gmail${email ? ` (${email})` : ""} is connected${where}. On the listing page in the Hub, Email seller › Open in Gmail now writes to the seller from it. It's the same Gmail on all your listings.`));
    return;
  }
  const name = NAMES[link.app];
  const what = link.app === "google-calendar"
    ? "I can now see your calendar and add events (always with a Confirm button), and your Hub appointments and open houses are copied into it."
    : "You can pick files from it in the Hub chat (paperclip › From Google Drive).";
  await withTeam(link.slackTeam, () => dmByEmail(user.email, `:white_check_mark: ${name} is connected. ${what} It's the same connection in the Hub.`));
}
