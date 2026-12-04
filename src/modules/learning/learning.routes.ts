import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/auth.js";
import * as s from "./learning.service.js";

const id = z.string().min(1).max(120);

// /api/v1/learning (signed in): SpaceMatch Academy and the 90-day plan.
export const learningRoutes = Router();
learningRoutes.use(requireAuth);
learningRoutes.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });

learningRoutes.get("/academy", async (req, res) => { res.json(await s.academyMine(req.user!)); });
learningRoutes.put("/academy/modules/:moduleId", async (req, res) => {
  await s.academyToggle(req.user!, id.parse(req.params.moduleId), z.object({ done: z.boolean() }).parse(req.body).done);
  res.json({ ok: true });
});
learningRoutes.post("/academy/quiz/:trackId", async (req, res) => {
  const { answers } = z.object({ answers: z.array(z.number().int()).max(50) }).parse(req.body);
  res.json(await s.academyQuiz(req.user!, id.parse(req.params.trackId), answers));
});
learningRoutes.get("/academy/team", async (req, res) => { res.json({ rows: await s.academyTeam(req.user!) }); });
learningRoutes.put("/academy/certify", async (req, res) => {
  const a = z.object({ email: z.email(), trackId: id, on: z.boolean() }).parse(req.body);
  await s.academyCertify(req.user!, a.email, a.trackId, a.on);
  res.json({ ok: true });
});
learningRoutes.get("/academy/files", async (req, res) => { res.json(await s.academyFiles(req.user!)); });

learningRoutes.get("/growth", async (req, res) => { res.json(await s.growthMine(req.user!)); });
learningRoutes.put("/growth/items/:itemId", async (req, res) => {
  await s.growthToggle(req.user!, id.parse(req.params.itemId), z.object({ done: z.boolean() }).parse(req.body).done);
  res.json({ ok: true });
});
learningRoutes.put("/growth/level", async (req, res) => {
  await s.growthLevel(req.user!, z.object({ level: z.number().int().min(1).max(10) }).parse(req.body).level);
  res.json({ ok: true });
});
learningRoutes.get("/growth/team", async (req, res) => { res.json({ rows: await s.growthTeam(req.user!) }); });
