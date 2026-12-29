// /api/v1/zenlist (signed in): the person's own Zenlist connection (Settings › App connections). Never returns the tokens.
//   GET    /zenlist/me        → { configured, connection | null }
//   GET    /zenlist/connect   → { url }   Zenlist's approval page (the browser goes there)
//   GET    /zenlist/callback  Zenlist sends the person back here → redirect to /settings?app=zenlist&zenlist=<result>
//   DELETE /zenlist/me        disconnect (ends the Hub's access at Zenlist when it can, forgets the tokens)
import { Router } from "express";
import { requireAuth } from "../../middlewares/auth.js";
import * as service from "./zenlist.service.js";

export const zenlistRoutes = Router();
zenlistRoutes.use(requireAuth, (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});

zenlistRoutes.get("/me", async (req, res) => { res.json(await service.status(req.user!)); });
zenlistRoutes.get("/connect", (req, res) => { res.json(service.connectUrl(req.user!)); });
zenlistRoutes.get("/callback", async (req, res) => {
  res.set("Referrer-Policy", "no-referrer"); // the code is in this URL
  res.redirect(await service.handleCallback(req.user!, req.query as Record<string, unknown>));
});
zenlistRoutes.delete("/me", async (req, res) => { res.json(await service.disconnect(req.user!)); });
