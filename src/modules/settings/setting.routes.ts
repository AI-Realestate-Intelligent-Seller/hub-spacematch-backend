import { Router } from "express";
import { requireAuth, requireRole } from "../../middlewares/auth.js";
import { getApiKeys } from "../api-keys/api-keys.service.js";
import { getLoginDomains, loginDomainsInput, saveLoginDomains } from "./login-domains.service.js";

// Public (no login): the allowed email domains, so the sign-up and invite forms can check an email
// before sending it. Mounted at /api/v1/public/login-domains.
export const publicLoginDomainRoutes = Router();
publicLoginDomainRoutes.get("/", async (_req, res) => {
  res.set("Cache-Control", "no-store").json({ domains: await getLoginDomains() });
});

export const settingRoutes = Router();

settingRoutes.use(requireAuth, requireRole("admin"));

settingRoutes.get("/login-domains", async (_req, res) => {
  res.set("Cache-Control", "no-store").json({ domains: await getLoginDomains() });
});

settingRoutes.put("/login-domains", async (req, res) => {
  const { domains } = loginDomainsInput.parse(req.body);
  res.set("Cache-Control", "no-store").json({ domains: await saveLoginDomains(domains, req.user!.email) });
});

// Admin › Settings › API keys: the AI keys in use (last 4 characters only), usage, plans and billing links.
// ?fresh=1 skips the 5-minute cache (the page's Refresh button).
settingRoutes.get("/api-keys", async (req, res) => {
  res.set("Cache-Control", "no-store").json(await getApiKeys(req, { fresh: req.query.fresh === "1" }));
});
