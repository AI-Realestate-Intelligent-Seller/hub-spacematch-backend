import express, { Router } from "express";
import { z } from "zod";
import { requireAuth, requirePermission, requireRole } from "../../middlewares/auth.js";
import * as c from "./user.controller.js";
import { rosterHeadshot } from "./user.service.js";

export const userRoutes = Router();

// Public (no login): the team roster. Mounted at /api/v1/public/roster.
export const publicRosterRoutes = Router();
publicRosterRoutes.get("/", c.roster); //     GET /api/v1/public/roster
publicRosterRoutes.get("/headshot/:email", async (req, res) => {
  const email = z.email().max(254).parse(req.params.email);
  res.set("Cache-Control", "public, max-age=300").redirect(await rosterHeadshot(email));
});

// Public (no login): invite / new-password links (the /join/<token> page). Mounted at /api/v1/invites.
export const inviteLinkRoutes = Router();
inviteLinkRoutes.get("/:token", c.checkAccessLink); //          GET  /api/v1/invites/:token
inviteLinkRoutes.post("/:token", c.acceptAccessLink); //        POST /api/v1/invites/:token { password }

// Public (no login): a "View as" tab closing ends its token (sendBeacon). Mounted at /api/v1/view-as.
export const viewAsRoutes = Router();
viewAsRoutes.post("/end", express.text({ type: "text/plain", limit: "2kb" }), c.endViewAs); // POST /api/v1/view-as/end { token }

// Every route here needs a signed-in user.
userRoutes.use(requireAuth);

// Own profile
userRoutes.get("/me", c.getMe); //            GET   /api/v1/users/me
userRoutes.patch("/me", c.updateMe); //       PATCH /api/v1/users/me
userRoutes.post("/me/onboarding", c.completeOnboarding); // POST /api/v1/users/me/onboarding (details after joining)
userRoutes.post("/me/tour", c.finishTour); //               POST /api/v1/users/me/tour (tour finished or skipped)
userRoutes.get("/me/cma-headshot", c.getCmaHeadshot);
userRoutes.put("/me/cma-headshot", express.raw({ type: "image/*", limit: "3mb" }), c.putCmaHeadshot);
userRoutes.put("/me/broker", c.chooseBroker); //            PUT  /api/v1/users/me/broker { brokerId | null } (agent asks to join / leaves)
userRoutes.get("/brokers", c.listBrokers); //                GET  /api/v1/users/brokers (active brokers, for pickers)
userRoutes.post("/me/delete-request", c.requestDeletion); // POST /api/v1/users/me/delete-request { reason? } (revokes access now)

// Admin: team roster and invitations
userRoutes.get("/invitations", requirePermission("users.manage"), c.listInvitations); //            GET    /api/v1/users/invitations
userRoutes.post("/invitations", requirePermission("users.manage"), c.inviteUser); //                POST   /api/v1/users/invitations
userRoutes.post("/invitations/:email/resend", requirePermission("users.manage"), c.resendInvitation); // POST /api/v1/users/invitations/:email/resend
userRoutes.delete("/invitations/:email", requirePermission("users.manage"), c.revokeInvitation); // DELETE /api/v1/users/invitations/:email
userRoutes.get("/", requirePermission("users.manage", "team.manage"), c.listUsers); //                        GET    /api/v1/users?role=&status=
userRoutes.delete("/:id", requireRole("admin"), c.deleteUser); //                     DELETE /api/v1/users/:id { confirmEmail } (permanent)
userRoutes.post("/:id/view-as", requireRole("admin"), c.startViewAs); //               POST   /api/v1/users/:id/view-as (read-only, one tab)
userRoutes.get("/:id/view-as", requireRole("admin"), c.viewAsHistory); //              GET    /api/v1/users/:id/view-as (who viewed it)
userRoutes.patch("/:id", requirePermission("users.manage"), c.adminUpdateUser); //                  PATCH  /api/v1/users/:id
