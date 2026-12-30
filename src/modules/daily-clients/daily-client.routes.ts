// /api/v1/daily-clients (signed in): Past clients of the day.
//   GET /daily-clients?agentEmail=…                         → { agentName, day, stale, error, stats, past, agents? }
//   PUT /daily-clients/:leadId/done { done, agentEmail? }   → { ok }   (kept in the Hub, never sent to Lofty)
// agentEmail is for staff who may open other agents' pages.
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/auth.js";
import * as service from "./daily-client.service.js";

const agentEmail = z.preprocess(v => v || undefined, z.email().optional());

export const dailyClientRoutes = Router();
dailyClientRoutes.use(requireAuth);

dailyClientRoutes.get("/", async (req, res) => {
  res.json(await service.mine(req.user!, agentEmail.parse(req.query.agentEmail)));
});

dailyClientRoutes.put("/:leadId/done", async (req, res) => {
  const body = z.object({ done: z.boolean(), agentEmail }).strict().parse(req.body);
  res.json(await service.markDone(req.user!, z.string().min(1).max(40).parse(req.params.leadId), body.done, body.agentEmail));
});
