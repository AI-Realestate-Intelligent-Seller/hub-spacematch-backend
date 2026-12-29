// /api/v1/lob-connection (signed in): the person's own Lob account (Settings › App connections › Lob).
//   GET    /          → { connection: { mode, testHint, liveHint, connectedAt } | null }   (never the keys)
//   POST   /connect   { testKey, liveKey? }   checks them with Lob, then saves them encrypted
//   DELETE /          disconnect (deletes the saved keys)
//   POST   /kohda     → { kohda }   make sure Kohda has the same keys (lob-connection.kohda.ts). The two above answer it too
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/auth.js";
import { shareWithKohda } from "./lob-connection.kohda.js";
import * as service from "./lob-connection.service.js";

const keys = z.object({ testKey: z.string().max(200), liveKey: z.string().max(200).optional() }).strict();

export const lobConnectionRoutes = Router();
lobConnectionRoutes.use(requireAuth, (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});
lobConnectionRoutes.get("/", async (req, res) => { res.json(await service.mine(req.user!)); });
lobConnectionRoutes.post("/connect", async (req, res) => {
  const saved = await service.connect(req.user!, keys.parse(req.body));
  res.json({ ...saved, kohda: await shareWithKohda(req.user!) });
});
lobConnectionRoutes.delete("/", async (req, res) => {
  const gone = await service.disconnect(req.user!);
  res.json({ ...gone, kohda: await shareWithKohda(req.user!) });
});
lobConnectionRoutes.post("/kohda", async (req, res) => { res.json({ kohda: await shareWithKohda(req.user!) }); });
