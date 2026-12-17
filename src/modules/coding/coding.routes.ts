// /api/v1/coding (admins only): the Coding desk (admin panel). See coding.service.ts for the steps.
//   GET  /coding/tasks                 → { missing, models, defaultBudgetCents, maxBudgetCents, tasks }
//   POST /coding/tasks                 { title, details, doneWhen?, model?, budgetCents?, shotKeys?, plan?, planSessionId? } → the task (the AI starts)
//   POST /coding/shots                 raw image (4 MB max) → { key }
//   POST /coding/plans                 { title, details, doneWhen?, model?, budgetCents?, shotKeys?, sessionId? } → { sessionId, file }
//   GET  /coding/plans/:session?file=  → { stage, note, steps, filesRead, costCents, plan?, error? }  (the page asks every few s)
//   POST /coding/plans/:session/stop   the form was closed: stop the AI planning
//   POST /coding/voice                 { transcript, current? } → { title, details, doneWhen, missing }  (spoken task → form)
//   GET  /coding/tasks/:id             → the task, brought up to date (the page asks every few seconds)
//   POST /coding/tasks/:id/changes     { text }   the AI continues on the same branch
//   POST /coding/tasks/:id/retry       fix a failed start, check, preview build or conflict
//   POST /coding/tasks/:id/budget      { budgetCents }
//   POST /coding/tasks/:id/approve     { heads, databaseUpdated? }   merges into main → Vercel puts it live
//   POST /coding/tasks/:id/reject
//   GET  /coding/tasks/:id/database    → { pending: [{ name, sql }] }   migrations the live database hasn't run
//   POST /coding/tasks/:id/database    { files } → { applied, task }  runs exactly those on the live database
import express, { Router } from "express";
import { z } from "zod";
import { previewLink } from "./coding.preview.js";
import { requireAuth, requireRole } from "../../middlewares/auth.js";
import { HttpError } from "../../utils/http-error.js";
import * as service from "./coding.service.js";
import { planBody, planFile, planSession, planStatus, startPlan, stopPlan } from "./coding.plan.js";
import { draftFromVoice, voiceBody } from "./coding.voice.js";

const idOf = (req: express.Request) => z.string().regex(/^[\w-]{10,40}$/, "Unknown task.").parse(req.params.id);

export const codingRoutes = Router();
codingRoutes.use(requireAuth, requireRole("admin"));
codingRoutes.get("/tasks", async (_req, res) => void res.json(await service.list()));
codingRoutes.post("/tasks", async (req, res) => void res.status(201).json(await service.create(req.user!, service.taskBody.parse(req.body))));
codingRoutes.post("/shots", express.raw({ type: "image/*", limit: "4mb" }), async (req, res) =>
  void res.json(await service.uploadShot(req.user!, req.body, String(req.headers["content-type"] ?? "").split(";")[0]!.trim())));
codingRoutes.post("/plans", async (req, res) => void res.status(201).json(await startPlan(req.user!, planBody.parse(req.body))));
codingRoutes.get("/plans/:session", async (req, res) => void res.json(await planStatus(planSession.parse(req.params.session), planFile.parse(req.query.file))));
codingRoutes.post("/plans/:session/stop", async (req, res) => void res.json(await stopPlan(planSession.parse(req.params.session))));
codingRoutes.post("/voice", async (req, res) => void res.json(await draftFromVoice(voiceBody.parse(req.body))));
codingRoutes.get("/tasks/:id", async (req, res) => void res.json(await service.get(idOf(req))));
codingRoutes.post("/tasks/:id/changes", async (req, res) => void res.json(await service.askForChanges(req.user!, idOf(req), service.changesBody.parse(req.body).text)));
codingRoutes.post("/tasks/:id/retry", async (req, res) => void res.json(await service.retry(idOf(req))));
codingRoutes.post("/tasks/:id/budget", async (req, res) => void res.json(await service.raiseBudget(idOf(req), service.budgetBody.parse(req.body).budgetCents)));
codingRoutes.get("/tasks/:id/database", async (req, res) => void res.json(await service.databaseChange(idOf(req))));
codingRoutes.post("/tasks/:id/database", async (req, res) =>
  void res.json(await service.applyDatabase(req.user!, idOf(req), service.filesBody.parse(req.body).files)));
// One click into the task's preview, signed in (coding.preview.ts). to: the page to open there.
codingRoutes.post("/tasks/:id/preview-link", async (req, res) =>
  void res.json(previewLink(req.user!, await service.loadTask(idOf(req)), typeof req.body?.to === "string" ? req.body.to : undefined)));
codingRoutes.post("/tasks/:id/approve", async (req, res) => void res.json(await service.approve(req.user!, idOf(req), service.approveBody.parse(req.body))));
codingRoutes.post("/tasks/:id/reject", async (req, res) => void res.json(await service.reject(idOf(req))));

codingRoutes.use((err: unknown, _req: express.Request, _res: express.Response, next: express.NextFunction) => {
  if ((err as { type?: string })?.type === "entity.too.large") return next(new HttpError(413, "too_large", "The screenshot is too big (4 MB max)."));
  next(err);
});
