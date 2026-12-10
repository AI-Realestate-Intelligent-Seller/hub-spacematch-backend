// /api/v1/coding (admins only): the Coding desk (admin panel). See coding.service.ts for the steps.
//   GET  /coding/tasks                 → { missing, models, defaultBudgetCents, maxBudgetCents, tasks }
//   POST /coding/tasks                 { title, details, doneWhen?, model?, budgetCents?, shotKeys? } → the task (the AI starts)
//   POST /coding/shots                 raw image (4 MB max) → { key }
//   GET  /coding/tasks/:id             → the task, brought up to date (the page asks every few seconds)
//   POST /coding/tasks/:id/changes     { text }   the AI continues on the same branch
//   POST /coding/tasks/:id/retry       fix a failed start, check, preview build or conflict
//   POST /coding/tasks/:id/budget      { budgetCents }
//   POST /coding/tasks/:id/approve     { heads, databaseUpdated? }   merges into main → Vercel puts it live
//   POST /coding/tasks/:id/reject
import express, { Router } from "express";
import { z } from "zod";
import { requireAuth, requireRole } from "../../middlewares/auth.js";
import { HttpError } from "../../utils/http-error.js";
import * as service from "./coding.service.js";

const idOf = (req: express.Request) => z.string().regex(/^[\w-]{10,40}$/, "Unknown task.").parse(req.params.id);

export const codingRoutes = Router();
codingRoutes.use(requireAuth, requireRole("admin"));
codingRoutes.get("/tasks", async (_req, res) => void res.json(await service.list()));
codingRoutes.post("/tasks", async (req, res) => void res.status(201).json(await service.create(req.user!, service.taskBody.parse(req.body))));
codingRoutes.post("/shots", express.raw({ type: "image/*", limit: "4mb" }), async (req, res) =>
  void res.json(await service.uploadShot(req.user!, req.body, String(req.headers["content-type"] ?? "").split(";")[0]!.trim())));
codingRoutes.get("/tasks/:id", async (req, res) => void res.json(await service.get(idOf(req))));
codingRoutes.post("/tasks/:id/changes", async (req, res) => void res.json(await service.askForChanges(req.user!, idOf(req), service.changesBody.parse(req.body).text)));
codingRoutes.post("/tasks/:id/retry", async (req, res) => void res.json(await service.retry(idOf(req))));
codingRoutes.post("/tasks/:id/budget", async (req, res) => void res.json(await service.raiseBudget(idOf(req), service.budgetBody.parse(req.body).budgetCents)));
codingRoutes.post("/tasks/:id/approve", async (req, res) => void res.json(await service.approve(req.user!, idOf(req), service.approveBody.parse(req.body))));
codingRoutes.post("/tasks/:id/reject", async (req, res) => void res.json(await service.reject(idOf(req))));

codingRoutes.use((err: unknown, _req: express.Request, _res: express.Response, next: express.NextFunction) => {
  if ((err as { type?: string })?.type === "entity.too.large") return next(new HttpError(413, "too_large", "The screenshot is too big (4 MB max)."));
  next(err);
});
