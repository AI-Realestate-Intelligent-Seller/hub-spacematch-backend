// /api/v1/giraffe360 (signed in): the person's own Giraffe360 connection (Settings › App connections). Never returns the tokens.
//   GET    /giraffe360/me        → { configured, connection | null }
//   GET    /giraffe360/connect   → { url }   Giraffe360's approval page (the browser goes there)
//   GET    /giraffe360/callback  Giraffe360 sends the person back here → redirect to /settings?app=giraffe360&giraffe360=<result>
//   DELETE /giraffe360/me        disconnect (ends the Hub's access at Giraffe360 when it can, forgets the tokens)
import { Router } from "express";
import { requireAuth } from "../../middlewares/auth.js";
import * as service from "./giraffe360.service.js";

export const giraffe360Routes = Router();
giraffe360Routes.use(requireAuth, (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});

giraffe360Routes.get("/me", async (req, res) => { res.json(await service.status(req.user!)); });
giraffe360Routes.get("/connect", (req, res) => { res.json(service.connectUrl(req.user!)); });
giraffe360Routes.get("/callback", async (req, res) => {
  res.set("Referrer-Policy", "no-referrer"); // the code is in this URL
  res.redirect(await service.handleCallback(req.user!, req.query as Record<string, unknown>));
});
giraffe360Routes.delete("/me", async (req, res) => { res.json(await service.disconnect(req.user!)); });
