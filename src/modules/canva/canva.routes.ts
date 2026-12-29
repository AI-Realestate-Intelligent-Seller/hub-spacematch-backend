// /api/v1/canva (signed in): the person's own Canva connection (Settings › App connections). Never returns the tokens.
//   GET    /canva/me        → { configured, connection | null }
//   GET    /canva/connect   → { url }   Canva's approval page (the browser goes there)
//   GET    /canva/callback  Canva sends the person back here → redirect to /settings?app=canva&canva=<result>
//   DELETE /canva/me        disconnect (ends the Hub's access at Canva when it can, forgets the tokens)
import { Router } from "express";
import { requireAuth } from "../../middlewares/auth.js";
import * as service from "./canva.service.js";

export const canvaRoutes = Router();
canvaRoutes.use(requireAuth, (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});

canvaRoutes.get("/me", async (req, res) => { res.json(await service.status(req.user!)); });
canvaRoutes.get("/connect", (req, res) => { res.json(service.connectUrl(req.user!)); });
canvaRoutes.get("/callback", async (req, res) => {
  res.set("Referrer-Policy", "no-referrer"); // the code is in this URL
  res.redirect(await service.handleCallback(req.user!, req.query as Record<string, unknown>));
});
canvaRoutes.delete("/me", async (req, res) => { res.json(await service.disconnect(req.user!)); });
