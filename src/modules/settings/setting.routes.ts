import { productionKeyWriter, providerVariables } from "../../config/env.js";
import { saveProviderKey } from "../api-keys/vercel.service.js";
import { Router } from "express";
import { requireAuth, requirePermission, requireRole } from "../../middlewares/auth.js";
import { getApiKeys } from "../api-keys/api-keys.service.js";
import { getLoginDomains, loginDomainsInput, saveLoginDomains } from "./login-domains.service.js";
import { editableRole, listPermissions, rolePermissionsInput, saveRolePermissions } from "./permissions.service.js";
import { cmaLimitsInput, getCmaLimits, saveCmaLimits } from "../cma/cma-limits.js";
import * as cmaService from "../cma/cma.service.js";
import * as cmaBuilderService from "../cma-builder/cma-builder.service.js";

// Public (no login): the allowed email domains, so the sign-up and invite forms can check an email
// before sending it. Mounted at /api/v1/public/login-domains.
export const publicLoginDomainRoutes = Router();
publicLoginDomainRoutes.get("/", async (_req, res) => {
  res.set("Cache-Control", "no-store").json({ domains: await getLoginDomains() });
});

export const settingRoutes = Router();

settingRoutes.use(requireAuth);

// Admin › Permissions: what each role may do.
settingRoutes.get("/permissions", requireRole("admin"), async (_req, res) => {
  res.set("Cache-Control", "no-store").json(await listPermissions());
});

settingRoutes.put("/permissions/:role", requireRole("admin"), async (req, res) => {
  const role = editableRole.parse(req.params.role);
  const { permissions } = rolePermissionsInput.parse(req.body);
  res.set("Cache-Control", "no-store").json(await saveRolePermissions(role, permissions, req.user!.email));
});

settingRoutes.get("/login-domains", requirePermission("settings.login_domains"), async (_req, res) => {
  res.set("Cache-Control", "no-store").json({ domains: await getLoginDomains() });
});

settingRoutes.put("/login-domains", requirePermission("settings.login_domains"), async (req, res) => {
  const { domains } = loginDomainsInput.parse(req.body);
  res.set("Cache-Control", "no-store").json({ domains: await saveLoginDomains(domains, req.user!.email) });
});

// Admin › Listings › CMA limits: monthly limits on or off (unlimited) and the numbers.
settingRoutes.get("/cma-limits", requirePermission("cma.manage"), async (_req, res) => {
  res.set("Cache-Control", "no-store").json(await getCmaLimits());
});

settingRoutes.put("/cma-limits", requirePermission("cma.manage"), async (req, res) => {
  const next = cmaLimitsInput.parse(req.body);
  const before = await getCmaLimits();
  const saved = await saveCmaLimits(next, req.user!.email);
  // Turned off: nothing waits for approval any more, so everything waiting goes ahead.
  let released = 0;
  if (before.enabled && !next.enabled) {
    released = (await cmaService.releaseWaiting(req.user!)) + (await cmaBuilderService.releaseWaiting(req.user!));
  }
  res.set("Cache-Control", "no-store").json({ ...saved, released });
});

// Admin › Settings › API keys: the AI keys in use (configuration status only), usage, plans and billing links.
// ?fresh=1 skips the 5-minute cache (the page's Refresh button).
settingRoutes.get("/api-keys", requireRole("admin"), async (req, res) => {
  res.set("Cache-Control", "no-store").json({
    ...await getApiKeys(req, { fresh: req.query.fresh === "1" }),
    keyVariables: productionKeyWriter ? providerVariables : null,
  });
});

settingRoutes.put("/api-keys", requireRole("admin"), async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!req.is("application/json")) return res.sendStatus(415);
  const result = await saveProviderKey(req.body, productionKeyWriter);
  res.status(result.status).json(result.body);
});
