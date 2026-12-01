import { Router } from "express";
import { requireAuth } from "../../middlewares/auth.js";
import * as c from "./voice-fill.controller.js";

// /api/v1/voice-fill (signed in): "Talk it in" on the CMA and lease forms.
export const voiceFillRoutes = Router();
voiceFillRoutes.use(requireAuth);
voiceFillRoutes.post("/session", c.session); // POST /voice-fill/session { languageCode?, keyterms?, vadSilenceSeconds? } → { url }
voiceFillRoutes.post("/parse", c.parse); //     POST /voice-fill/parse { mode, kind, transcript, today, options } → form fields
