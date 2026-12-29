// /api/v1/lob-connection (signed in): the person's own Lob account (Settings › App connections › Lob).
//   GET    /          → { connection: { mode, testHint, liveHint, connectedAt } | null }   (never the keys)
//   POST   /connect   { testKey, liveKey? }   checks them with Lob, then saves them encrypted
//   DELETE /          disconnect (deletes the saved keys)
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/auth.js";
import * as service from "./lob-connection.service.js";

const keys = z.object({ testKey: z.string().max(200), liveKey: z.string().max(200).optional() }).strict();

export const lobConnectionRoutes = Router();
lobConnectionRoutes.use(requireAuth, (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});
lobConnectionRoutes.get("/", async (req, res) => { res.json(await service.mine(req.user!)); });
lobConnectionRoutes.post("/connect", async (req, res) => { res.json(await service.connect(req.user!, keys.parse(req.body))); });
lobConnectionRoutes.delete("/", async (req, res) => { res.json(await service.disconnect(req.user!)); });
