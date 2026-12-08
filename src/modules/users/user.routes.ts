import express, { Router } from "express";
import { z } from "zod";
import { requireAuth, requireRole } from "../../middlewares/auth.js";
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

// Every route here needs a signed-in user.
userRoutes.use(requireAuth);

// Own profile
userRoutes.get("/me", c.getMe); //            GET   /api/v1/users/me
userRoutes.patch("/me", c.updateMe); //       PATCH /api/v1/users/me
userRoutes.post("/me/onboarding", c.completeOnboarding); // POST /api/v1/users/me/onboarding (details after joining)
userRoutes.post("/me/tour", c.finishTour); //               POST /api/v1/users/me/tour (tour finished or skipped)
userRoutes.get("/me/cma-headshot", c.getCmaHeadshot);
userRoutes.put("/me/cma-headshot", express.raw({ type: "image/*", limit: "3mb" }), c.putCmaHeadshot);

// Admin: team roster and invitations
userRoutes.get("/invitations", requireRole("admin"), c.listInvitations); //            GET    /api/v1/users/invitations
userRoutes.post("/invitations", requireRole("admin"), c.inviteUser); //                POST   /api/v1/users/invitations
userRoutes.post("/invitations/:email/resend", requireRole("admin"), c.resendInvitation); // POST /api/v1/users/invitations/:email/resend
userRoutes.delete("/invitations/:email", requireRole("admin"), c.revokeInvitation); // DELETE /api/v1/users/invitations/:email
userRoutes.get("/", requireRole("admin", "ops"), c.listUsers); //                        GET    /api/v1/users?role=&status=
userRoutes.patch("/:id", requireRole("admin"), c.adminUpdateUser); //                  PATCH  /api/v1/users/:id
