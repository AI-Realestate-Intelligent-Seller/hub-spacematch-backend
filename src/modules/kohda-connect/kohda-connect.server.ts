// /api/v1/kohda-connect/server (Kohda's server calls these, not people): for a chat with no open Hub page, in Slack.
//   POST /people   { emails }                → { people: [{ id, email, name, role }] }   those the new chat is on for
//   POST /session  { email, channel, team }  → { id, headers }   a short sign-in of theirs, for one answer
//   POST /end      { id }                    ends it
//   POST /slack-event   { team, event }      → { taken }   a new Slack message: true when it's the Coding desk's to answer
//   POST /slack-action  { team, payload }    → { taken }   a click on one of the Hub's own buttons there
// Every call carries Kohda's signature, made with the secret from connecting, over the exact bytes it sent: so these
// routes are mounted before express.json() (app.ts). Kohda's side: kohda/src/kohda/panel/remote.py.
import express, { type NextFunction, type Request, type Response, Router } from "express";
import { z } from "zod";
import { badRequest, HttpError } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import { kohdaTeam, withTeam } from "../slack/slack.team.js";
import * as service from "./kohda-connect.service.js";
import { validKohdaSignature } from "./kohda-connect.tokens.js";

const email = z.string().trim().toLowerCase().min(3).max(320);
const input = {
  people: z.object({ emails: z.array(email).max(5000) }),
  session: z.object({ email, channel: z.enum(["slack_dm", "slack_channel"]), team: z.string().max(40).default("") }),
  end: z.object({ id: z.string().min(1).max(2000) }),
  event: z.object({ team: service.teamInput, event: z.looseObject({}) }),
  action: z.object({ team: service.teamInput, payload: z.looseObject({}) }),
};

async function signed(req: Request, _res: Response, next: NextFunction) {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from("");
  const secret = await service.secretForServer();
  if (!secret || !validKohdaSignature(secret, req.path.slice(1), raw, req.header("x-kohda-timestamp"), req.header("x-kohda-signature"))) {
    logger.warn("kohda-connect: server call refused", { path: req.path, connected: Boolean(secret) });
    throw new HttpError(401, "bad_signature", "Bad signature.");
  }
  try {
    req.body = JSON.parse(raw.toString("utf8"));
  } catch {
    throw badRequest("Not JSON.");
  }
  next();
}

export const kohdaServerRoutes = Router();
kohdaServerRoutes.use(express.raw({ type: () => true, limit: "1mb" }), (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
}, signed);
kohdaServerRoutes.post("/people", async (req, res) => { res.json({ people: await service.peopleFor(input.people.parse(req.body).emails) }); });
kohdaServerRoutes.post("/session", async (req, res) => { res.json(await service.openSession(input.session.parse(req.body))); });
kohdaServerRoutes.post("/end", async (req, res) => { await service.endSession(input.end.parse(req.body).id); res.json({ ended: true }); });
// The work is done before answering: on Vercel nothing runs after it.
kohdaServerRoutes.post("/slack-event", async (req, res) => {
  const { team, event } = input.event.parse(req.body);
  const { handleKohdaEvent } = await import("../slack/slack.flow.js");
  res.json({ taken: await withTeam(kohdaTeam(team), () => handleKohdaEvent(event)) });
});
kohdaServerRoutes.post("/slack-action", async (req, res) => {
  const { team, payload } = input.action.parse(req.body);
  const { handleAction } = await import("../slack/slack.flow.js");
  await withTeam(kohdaTeam(team), () => handleAction(payload));
  res.json({ taken: true });
});
