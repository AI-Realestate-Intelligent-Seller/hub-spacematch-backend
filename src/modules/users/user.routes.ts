import express, { Router } from "express";
import { requireAuth, requireRole } from "../../middlewares/auth.js";
import * as c from "./user.controller.js";

export const userRoutes = Router();

// Public (no login): the team roster. Mounted at /api/v1/public/roster.
export const publicRosterRoutes = Router();
publicRosterRoutes.get("/", c.roster); //     GET /api/v1/public/roster

// Every route here needs a signed-in user.
userRoutes.use(requireAuth);

// Own profile
userRoutes.get("/me", c.getMe); //            GET   /api/v1/users/me
userRoutes.patch("/me", c.updateMe); //       PATCH /api/v1/users/me
userRoutes.get("/me/cma-headshot", c.getCmaHeadshot);
userRoutes.put("/me/cma-headshot", express.raw({ type: "image/*", limit: "3mb" }), c.putCmaHeadshot);

// Admin: team roster and invitations
userRoutes.get("/invitations", requireRole("admin"), c.listInvitations); //            GET    /api/v1/users/invitations
userRoutes.post("/invitations", requireRole("admin"), c.inviteUser); //                POST   /api/v1/users/invitations
userRoutes.delete("/invitations/:email", requireRole("admin"), c.revokeInvitation); // DELETE /api/v1/users/invitations/:email
userRoutes.get("/", requireRole("admin", "ops"), c.listUsers); //                        GET    /api/v1/users?role=&status=
userRoutes.patch("/:id", requireRole("admin"), c.adminUpdateUser); //                  PATCH  /api/v1/users/:id
