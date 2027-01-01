// /api/v1/slack-connect (Hub admins): workspaces added to the Hub's old bot (slack.workspaces.ts).
// New ones are added to Kohda instead: Admin › Kohda (modules/kohda-connect).
//   GET    /slack-connect/workspaces               → { workspaces }   (never the tokens)
//   POST   /slack-connect/workspaces/:team/welcome send the welcome DMs again
//   DELETE /slack-connect/workspaces/:team         disconnect (revokes the token at Slack and deletes it)
import { Router } from "express";
import { requireAuth, requireRole } from "../../middlewares/auth.js";
import * as service from "./slack.workspaces.js";

export const slackConnectRoutes = Router();
slackConnectRoutes.use(requireAuth, requireRole("admin"), (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});

slackConnectRoutes.get("/workspaces", async (_req, res) => { res.json(await service.list()); });
slackConnectRoutes.post("/workspaces/:team/welcome", async (req, res) => { res.json(await service.welcomeAgain(service.teamParam(req.params.team))); });
slackConnectRoutes.delete("/workspaces/:team", async (req, res) => { res.json(await service.removeWorkspace(service.teamParam(req.params.team), { revoke: true })); });
