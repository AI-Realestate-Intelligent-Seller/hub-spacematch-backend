import { Router } from "express";
import { requireAuth } from "../../middlewares/auth.js";
import * as c from "./tool-setup.controller.js";

// /api/v1/tool-setup (signed in): the user's own checklist.
export const toolSetupRoutes = Router();
toolSetupRoutes.use(requireAuth);
toolSetupRoutes.get("/", c.mine); //       GET   /tool-setup → ["Lofty", …]
toolSetupRoutes.patch("/", c.toggle); //   PATCH /tool-setup { tool, done } → new list
