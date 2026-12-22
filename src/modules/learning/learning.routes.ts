import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/auth.js";
import * as g from "./learning.growth.js";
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
learningRoutes.get("/academy/videos/:video", async (req, res) => { res.json(await s.academyVideo(req.user!, id.parse(req.params.video))); });

learningRoutes.get("/growth", async (req, res) => { res.json(await s.growthMine(req.user!)); });
// 90-day plan (2026-11-26 upgrade). ?agent=<email>: staff open an agent's plan (Help mode).
learningRoutes.get("/growth/plan", async (req, res) => {
  const agent = z.email().optional().parse(req.query.agent || undefined);
  res.json(await g.plan(req.user!, agent));
});
learningRoutes.put("/growth/items/:itemId", async (req, res) => {
  await g.toggle(req.user!, id.parse(req.params.itemId), z.object({ done: z.boolean() }).parse(req.body).done);
  res.json({ ok: true });
});
learningRoutes.put("/growth/level", async (req, res) => {
  await s.growthLevel(req.user!, z.object({ level: z.number().int().min(1).max(10) }).parse(req.body).level);
  res.json({ ok: true });
});
learningRoutes.get("/growth/team", async (req, res) => { res.json({ rows: await g.team(req.user!) }); });
learningRoutes.put("/growth/help-items/:itemId", async (req, res) => {
  const a = z.object({ agentEmail: z.email(), done: z.boolean() }).parse(req.body);
  await g.helpToggle(req.user!, a.agentEmail, id.parse(req.params.itemId), a.done);
  res.json({ ok: true });
});
learningRoutes.post("/growth/help", async (req, res) => {
  res.json(await g.requestHelp(req.user!, z.object({ itemId: id }).parse(req.body).itemId));
});
learningRoutes.delete("/growth/help/:itemId", async (req, res) => {
  await g.cancelHelp(req.user!, id.parse(req.params.itemId));
  res.json({ ok: true });
});
learningRoutes.get("/growth/help", async (req, res) => { res.json(await g.helpList(req.user!)); });
learningRoutes.post("/growth/help/done", async (req, res) => {
  const a = z.object({ agentEmail: z.email(), id }).parse(req.body);
  await g.helpDone(req.user!, a.agentEmail, a.id);
  res.json({ ok: true });
});
learningRoutes.put("/growth/mail", async (req, res) => {
  await g.setMail(req.user!, z.object({ on: z.boolean() }).parse(req.body).on);
  res.json({ ok: true });
});
// Sends that Monday email to the signed-in person (staff may pick an agent) so they can see it.
learningRoutes.post("/growth/mail/test", async (req, res) => {
  res.json(await g.mailTest(req.user!, z.object({ agentEmail: z.email().optional() }).parse(req.body ?? {}).agentEmail));
});
