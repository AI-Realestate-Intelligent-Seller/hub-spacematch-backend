// /api/v1/slack-connect (Hub admins): connecting Slack workspaces with "Add to Slack" (slack.workspaces.ts).
//   GET    /slack-connect/workspaces               → { canConnect, redirectUri, workspaces }   (never the tokens)
//   GET    /slack-connect/connect                  → { url }   Slack's "Allow" page (the browser goes there)
//   GET    /slack-connect/callback                 Slack sends the admin back here → redirect to admin Settings ?slack=<result>
//   POST   /slack-connect/workspaces/:team/welcome send the welcome DMs again
//   DELETE /slack-connect/workspaces/:team         disconnect (revokes the token at Slack and deletes it)
// The callback needs no cookie (it may be on the API/ngrok address); its signed state names the admin.
import { Router } from "express";
import { requireAuth, requireRole } from "../../middlewares/auth.js";
import * as service from "./slack.workspaces.js";

export const slackConnectRoutes = Router();
// Before the sign-in check: the signed state identifies the admin (see handleCallback).
slackConnectRoutes.get("/callback", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  res.set("Referrer-Policy", "no-referrer"); // the code is in this URL
  res.redirect(await service.handleCallback(req.query as Record<string, unknown>));
});
slackConnectRoutes.use(requireAuth, requireRole("admin"), (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});

slackConnectRoutes.get("/workspaces", async (_req, res) => { res.json(await service.list()); });
slackConnectRoutes.get("/connect", (req, res) => { res.json(service.connectUrl(req.user!)); });
slackConnectRoutes.post("/workspaces/:team/welcome", async (req, res) => { res.json(await service.welcomeAgain(service.teamParam(req.params.team))); });
slackConnectRoutes.delete("/workspaces/:team", async (req, res) => { res.json(await service.removeWorkspace(service.teamParam(req.params.team), { revoke: true })); });
