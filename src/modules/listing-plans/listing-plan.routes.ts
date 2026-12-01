import { Router } from "express";
import { requireAuth } from "../../middlewares/auth.js";
import * as c from "./listing-plan.controller.js";

// /api/v1/listings/:id/plan (signed in): the listing's Neighborhood & marketing plan.
export const listingPlanRoutes = Router();
listingPlanRoutes.use(requireAuth);
listingPlanRoutes.get("/:id/plan", c.get); //      GET  /listings/:id/plan
listingPlanRoutes.post("/:id/plan", c.request); // POST /listings/:id/plan { neighborhood?, notes? } → build or rebuild
