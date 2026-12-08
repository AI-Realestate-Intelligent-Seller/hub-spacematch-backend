import { Router } from "express";
import { requireAuth, requireRole } from "../../middlewares/auth.js";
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
