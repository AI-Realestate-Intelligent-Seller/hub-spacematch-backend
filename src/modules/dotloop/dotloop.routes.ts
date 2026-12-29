// /api/v1/dotloop (signed in): the agent's own dotloop connection, read-only.
//   GET    /dotloop/me           → { configured, connection | null }    (never the tokens)
//   GET    /dotloop/connect      → { url }   dotloop's approval page (the browser goes there)
//   GET    /dotloop/callback     dotloop sends the agent back here → redirect to Settings ?dotloop=<result>
//   PATCH  /dotloop/me           { enabled }  pause / resume the sync
//   DELETE /dotloop/me           disconnect (revokes the Hub's access, forgets the copied loops)
//   POST   /dotloop/sync         sync now (at most every 2 minutes)
//   GET    /dotloop/loops        ?agent=<email> | ?all=1 (staff)   the copied loops
//   GET    /dotloop/connections  staff: who is connected and how their sync is doing
import { Router } from "express";
import { z } from "zod";
import { requireAuth, requirePermission } from "../../middlewares/auth.js";
import * as service from "./dotloop.service.js";

export const dotloopRoutes = Router();
dotloopRoutes.use(requireAuth, (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});

dotloopRoutes.get("/me", async (req, res) => { res.json(await service.mine(req.user!)); });
dotloopRoutes.get("/connect", (req, res) => { res.json(service.connectUrl(req.user!)); });
dotloopRoutes.get("/callback", async (req, res) => {
  res.set("Referrer-Policy", "no-referrer"); // the code is in this URL
  res.redirect(await service.handleCallback(req.user!, req.query as Record<string, unknown>));
});
dotloopRoutes.patch("/me", async (req, res) => {
  res.json(await service.setEnabled(req.user!, z.object({ enabled: z.boolean() }).parse(req.body).enabled));
});
dotloopRoutes.delete("/me", async (req, res) => { res.json(await service.disconnect(req.user!)); });
dotloopRoutes.post("/sync", async (req, res) => { res.json(await service.syncNow(req.user!)); });
dotloopRoutes.get("/loops", async (req, res) => {
  const q = z.object({ agent: z.email().max(200).optional(), all: z.enum(["1", "true"]).optional() }).parse(req.query);
  res.json(await service.loops(req.user!, { agent: q.agent, all: !!q.all }));
});
dotloopRoutes.get("/connections", requirePermission("agents.act_for"), async (req, res) => {
  res.json(await service.connectionsOverview(req.user!));
});
