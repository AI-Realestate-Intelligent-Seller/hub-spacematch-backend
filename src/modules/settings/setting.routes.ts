import { Router } from "express";
import { requireAuth, requireRole } from "../../middlewares/auth.js";
import { getLoginDomains, loginDomainsInput, saveLoginDomains } from "./login-domains.service.js";

export const settingRoutes = Router();

settingRoutes.use(requireAuth, requireRole("admin"));

settingRoutes.get("/login-domains", async (_req, res) => {
  res.set("Cache-Control", "no-store").json({ domains: await getLoginDomains() });
});

settingRoutes.put("/login-domains", async (req, res) => {
  const { domains } = loginDomainsInput.parse(req.body);
  res.set("Cache-Control", "no-store").json({ domains: await saveLoginDomains(domains, req.user!.email) });
});
