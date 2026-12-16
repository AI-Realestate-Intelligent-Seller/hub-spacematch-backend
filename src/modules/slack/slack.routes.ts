// /api/v1/slack (Slack calls these, not people): the Slack app's Request URLs.
//   POST /slack/events   Event Subscriptions: the URL check ("challenge") and events (mentions, messages)
//   POST /slack/actions  Interactivity: button clicks
// Every call must carry Slack's signature over the exact bytes it sent, so these routes are mounted before
// express.json() (app.ts). What a mention, a reply or a button does is in slack.flow.ts.
// The work is done before answering (on Vercel nothing runs after the answer). Slack retries after 3 s; retries
// are answered at once and ignored, so nothing runs twice.
import { createHmac, timingSafeEqual } from "node:crypto";
import express, { type Request, Router } from "express";
import { config } from "../../config/index.js";
import { logger } from "../../utils/logger.js";
import { handleAction, handleEvent, type SlackEvent } from "./slack.flow.js";
import { withTeam } from "./slack.team.js";
import { channelCreated } from "./slack.channels.js";
import { removeWorkspace } from "./slack.workspaces.js";

const FIVE_MINUTES = 5 * 60;

/** Slack's request signing: v0=HMAC-SHA256(signing secret, "v0:<timestamp>:<raw body>"), at most 5 minutes old. */
export function validSlackSignature(secret: string, raw: Buffer, timestamp: string | undefined, signature: string | undefined, now = Date.now()) {
  if (!timestamp || !signature || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(Math.floor(now / 1000) - Number(timestamp)) > FIVE_MINUTES) return false; // replayed
  const expected = Buffer.from(`v0=${createHmac("sha256", secret).update(`v0:${timestamp}:`).update(raw).digest("hex")}`);
  const actual = Buffer.from(signature);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function verified(req: Request) {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from("");
  const secret = config.slack.signingSecret;
  if (!secret) return { ok: false as const, status: 503, message: "Slack isn't set up on this Hub (SLACK_SIGNING_SECRET is missing)." };
  if (!validSlackSignature(secret, raw, req.header("x-slack-request-timestamp"), req.header("x-slack-signature"))) {
    const ts = Number(req.header("x-slack-request-timestamp"));
    const why = !req.header("x-slack-signature") ? "no signature (not from Slack?)"
      : Math.abs(Date.now() / 1000 - ts) > FIVE_MINUTES ? "timestamp more than 5 minutes off (check this computer's clock)"
      : !/^[0-9a-f]{32}$/.test(secret) ? `SLACK_SIGNING_SECRET doesn't look like a Signing Secret (expected 32 characters 0-9 a-f${secret.startsWith("xapp-") ? "; this is an app-level token" : secret.startsWith("xoxb-") ? "; this is the bot token" : ""})`
      : "signature doesn't match: SLACK_SIGNING_SECRET is from another Slack app, or was regenerated";
    logger.warn("slack: request refused", { reason: why });
    return { ok: false as const, status: 401, message: "Bad Slack signature." };
  }
  return { ok: true as const, raw };
}

export const slackRoutes = Router();
slackRoutes.use(express.raw({ type: "*/*", limit: "1mb" }));
slackRoutes.use((_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

slackRoutes.post("/events", async (req, res) => {
  const check = verified(req);
  if (!check.ok) {
    res.status(check.status).json({ error: check.message });
    return;
  }
  let body: { type?: string; challenge?: string; team_id?: string; event?: SlackEvent };
  try {
    body = JSON.parse(check.raw.toString("utf8"));
  } catch {
    res.status(400).json({ error: "Not JSON." });
    return;
  }
  // Saving the Request URL in the Slack app: Slack sends a challenge and expects it back.
  if (body.type === "url_verification") {
    res.json({ challenge: body.challenge });
    return;
  }
  // Membership is idempotent. Allow Slack to retry transient lookup or join failures.
  if (body.type === "event_callback" && body.event?.type === "channel_created") {
    const channel: unknown = body.event.channel;
    const id = typeof channel === "object" && channel && "id" in channel ? channel.id : null;
    if (body.team_id && typeof id === "string") {
      try {
        await channelCreated(body.team_id, id);
      } catch (error) {
        logger.warn("slack: auto-join failed", { team: body.team_id, channel: id, error: String(error) });
        res.sendStatus(503);
        return;
      }
    }
    res.sendStatus(200);
    return;
  }
  // Slack retries when we're slow (> 3 s); the first try already handled it.
  if (req.header("x-slack-retry-num")) {
    res.sendStatus(200);
    return;
  }
  // The app was removed from a workspace (or its token revoked): forget that workspace's token.
  if (body.type === "event_callback" && body.team_id && (body.event?.type === "app_uninstalled" || body.event?.type === "tokens_revoked")) {
    await removeWorkspace(body.team_id, { revoke: false }).catch(e => logger.warn("slack: uninstall cleanup failed", { error: String(e).slice(0, 200) }));
    res.sendStatus(200);
    return;
  }
  if (body.type === "event_callback" && body.event) {
    await withTeam(body.team_id, () => handleEvent(body.event!)).catch(e => logger.warn("slack: event failed", { type: body.event?.type, error: String((e as Error)?.stack ?? e).slice(0, 500) }));
  }
  res.sendStatus(200);
});

slackRoutes.post("/actions", async (req, res) => {
  const check = verified(req);
  if (!check.ok) {
    res.status(check.status).json({ error: check.message });
    return;
  }
  // Button clicks arrive as a form field "payload" (JSON).
  const payload = new URLSearchParams(check.raw.toString("utf8")).get("payload");
  let p: Parameters<typeof handleAction>[0] | null = null;
  try {
    p = payload ? JSON.parse(payload) : null;
  } catch {
    // not JSON: acknowledged and ignored
  }
  const team = (p as { team?: { id?: string } } | null)?.team?.id;
  if (p && !req.header("x-slack-retry-num")) await withTeam(team, () => handleAction(p!)).catch(e => logger.warn("slack: action failed", { error: String((e as Error)?.stack ?? e).slice(0, 500) }));
  res.sendStatus(200);
});
