// /api/v1/rezen (signed in): the agent's own reZEN connection (Settings → App connections → reZEN).
//   GET    /rezen/me        → { connection: {...} | null }   (never the key)
//   POST   /rezen/connect   { apiKey }   checks it with reZEN, then saves it encrypted
//   DELETE /rezen/me        disconnect (deletes the saved key)
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/auth.js";
import * as service from "./rezen.service.js";

export const rezenRoutes = Router();
rezenRoutes.use(requireAuth, (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});

rezenRoutes.get("/me", async (req, res) => { res.json(await service.mine(req.user!)); });
rezenRoutes.post("/connect", async (req, res) => {
  res.json(await service.connect(req.user!, z.object({ apiKey: z.string().max(500) }).parse(req.body).apiKey));
});
rezenRoutes.delete("/me", async (req, res) => { res.json(await service.disconnect(req.user!)); });
