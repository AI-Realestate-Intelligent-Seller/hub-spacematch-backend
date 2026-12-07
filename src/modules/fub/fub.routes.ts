// /api/v1/fub (signed in): the agent's own Follow Up Boss connection (Settings → Follow Up Boss).
//   GET    /fub/me              → { connection: {...} | null }   (never the key)
//   POST   /fub/connect         { apiKey }   checks it with FUB, then saves it encrypted
//   PATCH  /fub/me              { enabled }  pause / resume copying Hub leads
//   DELETE /fub/me              disconnect (deletes the saved key)
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/auth.js";
import * as service from "./fub.service.js";

export const fubRoutes = Router();
fubRoutes.use(requireAuth, (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});

fubRoutes.get("/me", async (req, res) => { res.json(await service.mine(req.user!)); });
fubRoutes.post("/connect", async (req, res) => {
  res.json(await service.connect(req.user!, z.object({ apiKey: z.string().max(200) }).parse(req.body).apiKey));
});
fubRoutes.patch("/me", async (req, res) => {
  res.json(await service.setEnabled(req.user!, z.object({ enabled: z.boolean() }).parse(req.body).enabled));
});
fubRoutes.delete("/me", async (req, res) => { res.json(await service.disconnect(req.user!)); });
