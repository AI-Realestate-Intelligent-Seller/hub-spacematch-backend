// /api/v1/hot-sheet (signed in): yesterday's MLS changes in the agent's areas, with their matching Lofty buyers.
//   GET  /hot-sheet?agentEmail=…                                        → { connected, areas, sheet, buyers, agents? }
//   POST /hot-sheet/postcards { day, key, city, state, zip, agentEmail? } → { campaignId, reused, sentOn }  (a draft)
// Areas are saved with PATCH /market-me/settings.
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/auth.js";
import * as service from "./hot-sheet.service.js";

const agentEmail = z.preprocess(v => v || undefined, z.email().optional());
const postcardBody = z.object({
  day: z.iso.date(), key: z.string().min(1).max(80), agentEmail,
  city: z.string().trim().min(1, "Add the city.").max(60), state: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, "Use the two-letter state."),
  zip: z.string().trim().regex(/^\d{5}(-\d{4})?$/, "Use a 5-digit ZIP code."),
}).strict();

export const hotSheetRoutes = Router();
hotSheetRoutes.use(requireAuth);

hotSheetRoutes.get("/", async (req, res) => {
  res.json(await service.mine(req.user!, agentEmail.parse(req.query.agentEmail)));
});

hotSheetRoutes.post("/postcards", async (req, res) => {
  res.status(201).json(await service.postcard(req.user!, postcardBody.parse(req.body)));
});
