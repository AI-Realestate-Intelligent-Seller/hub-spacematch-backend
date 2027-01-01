// /api/v1/kohda-connect: standalone Kohda on the Hub (docs in kohda-pack/README.md).
// Anyone signed in:
//   GET    /chat       → { chat: "hub" } or { chat: "standalone", panelId, script }   which chat this person gets
//   GET    /token      → { token }   who is signed in, for Kohda (10 minutes); 403 when the new chat isn't on for them
//   GET    /my-slack   → { on, available, workspaces, connection }   their own Slack account (Settings › App connections; connecting is for admins)
//   POST   /my-slack   → { url }   Slack's Allow page, which leads back to Settings · DELETE /my-slack   disconnect
// Admins (Admin › Kohda):
//   GET    /           → { configured, audience, connection, project, problem, skills }
//   GET    /activity   → { connected, rows, usage }   what people had Kohda change, and what they used (30 days)
//   POST   /connect    connect the Hub to Kohda, server to server (KOHDA_CONNECT_KEY)
//   GET    /actions    what Kohda may do in the Hub, with the switches
//   PUT    /actions    { id, switches, allowDeletes?, approve }
//   GET    /chat-settings · PUT /chat-settings   limits and tools of the Hub's chat
//   GET    /slack      → { canConnect, ready, workspaces }   where Kohda answers in Slack
//   POST   /slack      → { url }   Slack's Allow page, which leads back to Admin › Kohda
//   POST   /slack/:team/welcome · DELETE /slack/:team
//   POST   /sync       send the skills now
//   PUT    /settings   { audience: "off" | "admins" | "everyone" }
//   DELETE /           disconnect
import { Router } from "express";
import { requireAuth, requireRole } from "../../middlewares/auth.js";
import { shareIfNeeded } from "../lob-connections/lob-connection.kohda.js";
import * as service from "./kohda-connect.service.js";

export const kohdaConnectRoutes = Router();
kohdaConnectRoutes.use(requireAuth, (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});

kohdaConnectRoutes.get("/chat", async (req, res) => { res.json(await service.chatFor(req.user!, Boolean(req.viewAs))); });
kohdaConnectRoutes.get("/token", async (req, res) => {
  const token = await service.tokenFor(req.user!, Boolean(req.viewAs)); // 403 when the chat isn't on for them
  await shareIfNeeded(req.user!);
  res.json(token);
});
kohdaConnectRoutes.get("/my-slack", async (req, res) => { res.json(await service.mySlack(req.user!)); });
kohdaConnectRoutes.post("/my-slack", async (req, res) => { res.json(await service.connectMySlack(req.user!)); });
kohdaConnectRoutes.delete("/my-slack", async (req, res) => { res.json(await service.disconnectMySlack(req.user!)); });

kohdaConnectRoutes.use(requireRole("admin"));
kohdaConnectRoutes.get("/", async (_req, res) => { res.json(await service.status()); });
kohdaConnectRoutes.get("/activity", async (_req, res) => { res.json(await service.activity()); });
kohdaConnectRoutes.post("/connect", async (req, res) => { res.json(await service.connect(req.user!)); });
kohdaConnectRoutes.get("/actions", async (_req, res) => { res.json(await service.actions()); });
kohdaConnectRoutes.put("/actions", async (req, res) => { res.json(await service.saveActions(req.user!, service.actionsInput.parse(req.body))); });
kohdaConnectRoutes.get("/chat-settings", async (_req, res) => { res.json(await service.chatSettings()); });
kohdaConnectRoutes.put("/chat-settings", async (req, res) => { res.json(await service.saveChatSettings(req.user!, service.settingsInput.parse(req.body))); });
kohdaConnectRoutes.get("/slack", async (_req, res) => { res.json(await service.slack()); });
kohdaConnectRoutes.post("/slack", async (req, res) => { res.json(await service.addToSlack(req.user!)); });
kohdaConnectRoutes.post("/slack/:team/welcome", async (req, res) => { res.json(await service.welcomeSlack(service.teamInput.parse(req.params.team))); });
kohdaConnectRoutes.delete("/slack/:team", async (req, res) => { res.json(await service.removeSlack(req.user!, service.teamInput.parse(req.params.team))); });
kohdaConnectRoutes.post("/sync", async (req, res) => { await service.sync(req.user!.email); res.json(await service.status()); });
kohdaConnectRoutes.put("/settings", async (req, res) => { res.json(await service.setAudience(req.user!, service.audienceInput.parse(req.body).audience)); });
kohdaConnectRoutes.delete("/", async (req, res) => { res.json(await service.disconnect(req.user!)); });
