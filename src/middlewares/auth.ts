// requireAuth: loads the signed-in user from the session cookie into req.user (or replies 401).
// requireRole: allows only the given roles (or replies 403). Use after requireAuth.
import type { NextFunction, Request, Response } from "express";
import { fromNodeHeaders } from "better-auth/node";
import { cacheSessionUser, getCachedSessionUser, sessionCacheKey } from "../integrations/cache/auth-cache.js";
import { authClientFromHeaders, authConnectionError, getAuth } from "../modules/auth/auth.js";
import { serveCachedForUser } from "./api-cache.js";
import { ROLES, type Role } from "../types/auth.js";
import { loadPermissions } from "../modules/settings/permissions.service.js";
import { can, type Permission } from "../shared/permissions.js";
import { forbidden, serviceUnavailable, unauthorized } from "../utils/http-error.js";

// Admin "View as" (modules/users/view-as.service): the tab sends this header with the admin's own sign-in cookie;
// the token must belong to that admin. req.user then becomes the viewed account, read-only.
const VIEW_AS_HEADER = "x-view-as";
const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  // Several routers share a path (/listings has four): check the session once per request.
  if (!req.user) {
    await loadPermissions(); // what each role may do, for can() and requirePermission
    await loadUser(req);
    const token = req.headers[VIEW_AS_HEADER];
    if (typeof token === "string" && token) {
      const { resolveViewAs } = await import("../modules/users/view-as.service.js");
      const admin = req.user!;
      const { user, session } = await resolveViewAs(token, admin);
      req.user = user;
      req.viewAs = { sessionId: session.id, adminId: admin.id, adminEmail: admin.email };
      res.setHeader("x-view-as", "1");
    }
  }
  if (req.viewAs && !READ_METHODS.has(req.method)) throw forbidden("You're viewing this account (view only). Nothing can be changed.");
  // Signed-in GET with a cached response (middlewares/api-cache): send it and stop here.
  if (await serveCachedForUser(req, res)) return;
  next();
}

async function loadUser(req: Request) {
  const headers = fromNodeHeaders(req.headers);
  const client = authClientFromHeaders(headers);
  const cacheKey = sessionCacheKey(client, req.headers.cookie);
  const cached = cacheKey ? await getCachedSessionUser(cacheKey) : undefined;
  if (cached) {
    req.user = cached;
    return;
  }
  const auth = getAuth(client);
  const session = await auth.api.getSession({ headers }).catch(async error => {
    // A failed query or another request may have replaced the pool during this lookup.
    const current = getAuth(client);
    if (current === auth) {
      if (authConnectionError(error)) throw serviceUnavailable("Session lookup is temporarily unavailable. Please try again.");
      throw error;
    }
    try {
      return await current.api.getSession({ headers });
    } catch (retryError) {
      if (authConnectionError(retryError) || getAuth(client) !== current) throw serviceUnavailable("Session lookup is temporarily unavailable. Please try again.");
      throw retryError;
    }
  });
  if (!session) throw unauthorized();

  const user = session.user;
  if (user.status === "removed") throw unauthorized("This account has been removed. Contact a SpaceMatch admin.");
  const role = ROLES.includes(user.role as Role) ? (user.role as Role) : "guest";

  req.user = { id: user.id, email: user.email, name: user.name, role };
  if (cacheKey) await cacheSessionUser(cacheKey, req.user);
}

/** Allows people whose role has at least one of these permissions (shared/permissions.ts). */
export function requirePermission(...anyOf: Permission[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) throw unauthorized();
    if (!anyOf.some(p => can(req.user!, p))) throw forbidden();
    next();
  };
}

export function requireRole(...allowed: Role[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) throw unauthorized();
    if (!allowed.includes(req.user.role)) throw forbidden();
    next();
  };
}
