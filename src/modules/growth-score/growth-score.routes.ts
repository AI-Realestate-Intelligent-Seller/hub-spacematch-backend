// /api/v1/growth-score (signed in). Agents: their own card. Admin/ops: any card (?agentEmail=) + the ranking.
//   GET  /growth-score/card?agentEmail=…   → card | { none: true } | null
//   GET  /growth-score/team                → { list, gbp } | null (staff only)
//   PUT  /growth-score/profile             { agentEmail?, niche, instagram, youtube, links, zillowReviews } → saves + checks now
//   POST /growth-score/recheck             { agentEmail? }   (once per 10 min)
//   POST /growth-score/gbp-invited         agent says they added team@ as Manager
//   POST /growth-score/staff               { agentEmail, gbpLocation?, zillowVerified? } (staff)
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/auth.js";
import * as service from "./growth-score.service.js";

const email = z.email().max(200).optional();

export const growthScoreRoutes = Router();
growthScoreRoutes.use(requireAuth);

growthScoreRoutes.get("/card", async (req, res) => {
  res.json(await service.myCard(req.user!, email.parse(req.query.agentEmail || undefined)));
});
growthScoreRoutes.get("/team", async (req, res) => {
  res.json(await service.team(req.user!));
});
growthScoreRoutes.put("/profile", async (req, res) => {
  const b = z
    .object({
      agentEmail: email,
      niche: z.string().max(400).optional(),
      instagram: z.string().max(200).optional(),
      youtube: z.string().max(300).optional(),
      links: z.record(z.string().max(40), z.string().max(400)).optional(),
      zillowReviews: z.number().nullable().optional(),
    })
    .parse(req.body);
  res.json(await service.saveProfile(req.user!, b));
});
growthScoreRoutes.post("/recheck", async (req, res) => {
  res.json(await service.recheck(req.user!, z.object({ agentEmail: email }).parse(req.body ?? {}).agentEmail));
});
growthScoreRoutes.post("/gbp-invited", async (req, res) => {
  res.json(await service.gbpInvited(req.user!));
});
growthScoreRoutes.post("/staff", async (req, res) => {
  const b = z.object({ agentEmail: z.email(), gbpLocation: z.string().max(200).optional(), zillowVerified: z.boolean().optional() }).parse(req.body);
  res.json(await service.staffSet(req.user!, b));
});
