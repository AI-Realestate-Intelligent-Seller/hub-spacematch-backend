// /api/v1/github (admins only): the signed-in admin's own GitHub connection (Settings › App connections). Each admin has
// their own; nobody sees or changes another's. Never returns the token.
//   GET    /github           → { configured, connection | null }
//   GET    /github/connect   → { url }   GitHub's approval page (the browser goes there)
//   GET    /github/callback  GitHub sends the admin back here → redirect to /settings?app=github&github=<result>
//   GET    /github/reach     → { organizations, repositories, truncated }   what the connection can reach
//   DELETE /github           disconnect (ends their access at GitHub, forgets their token; others' stay)
import { Router } from "express";
import { requireAuth, requireRole } from "../../middlewares/auth.js";
import * as service from "./github.service.js";

export const githubRoutes = Router();
githubRoutes.use(requireAuth, requireRole("admin"), (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});

githubRoutes.get("/", async (req, res) => { res.json(await service.status(req.user!)); });
githubRoutes.get("/connect", (req, res) => { res.json(service.connectUrl(req.user!)); });
githubRoutes.get("/callback", async (req, res) => {
  res.set("Referrer-Policy", "no-referrer"); // the code is in this URL
  res.redirect(await service.handleCallback(req.user!, req.query as Record<string, unknown>));
});
githubRoutes.get("/reach", async (req, res) => { res.json(await service.reach(req.user!)); });
githubRoutes.delete("/", async (req, res) => { res.json(await service.disconnect(req.user!)); });
