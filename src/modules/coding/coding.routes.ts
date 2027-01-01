// /api/v1/coding (admins only): the Coding desk (admin panel). See coding.service.ts for the steps.
//   GET  /coding/tasks                 → { missing, missingForOwn, models, defaultBudgetCents, maxBudgetCents, tasks }
//   GET  /coding/repos[?fresh=1]       → { connected, needsReconnect, repos: [{ fullName, private }] }  the caller's own writable repos
//   POST /coding/tasks                 { title, details, doneWhen?, model?, budgetCents?, shotKeys?, plan?, planSessionId?, repo? } → the task (the AI starts)
//                                      repo: "owner/name" of the caller's own repo (coding.repos.ts); empty = the Hub
//   POST /coding/shots                 raw image (4 MB max) → { key }
//   POST /coding/plans                 { title, details, doneWhen?, model?, budgetCents?, shotKeys?, sessionId?, repo? } → { sessionId, file }
//   GET  /coding/plans/:session?file=  → { stage, note, steps, filesRead, costCents, plan?, error? }  (the page asks every few s)
//   POST /coding/plans/:session/stop   the form was closed: stop the AI planning
//   POST /coding/voice                 { transcript, current? } → { title, details, doneWhen, missing, repo }  (spoken task → form)
// A task in an admin's own repo exists only for that admin: for anyone else every /tasks/:id answers 404.
//   GET  /coding/tasks/:id             → the task, brought up to date (the page asks every few seconds)
//   POST /coding/tasks/:id/changes     { text }   the AI continues on the same branch
//   POST /coding/tasks/:id/retry       fix a failed start, check, preview build or conflict
//   POST /coding/tasks/:id/budget      { budgetCents }
//   POST /coding/tasks/:id/approve     { heads }   updates the live database (additions only), merges into main → live
//   POST /coding/tasks/:id/reject      also undoes the task's database change on the test database
//   POST /coding/tasks/:id/preview     → { url, expiresAt }   the preview's link: no sign-in, one hour
//   GET  /coding/tasks/:id/database    → { pending: [{ name, sql }], error }   what Approve adds to the live database
import express, { Router } from "express";
import { z } from "zod";
import { makePreviewLink } from "./coding.drawn.js";
import { previewLink } from "./coding.preview.js";
import { requireAuth, requireRole } from "../../middlewares/auth.js";
import { HttpError } from "../../utils/http-error.js";
import * as service from "./coding.service.js";
import { planBody, planFile, planSession, planStatus, startPlan, stopPlan } from "./coding.plan.js";
import { draftFromVoice, voiceBody } from "./coding.voice.js";
import { writableRepos } from "./coding.repos.js";

/** The task id, once it's clear the caller may see that task. */
const idOf = async (req: express.Request) => (await service.mustSee(req.user!, z.string().regex(/^[\w-]{10,40}$/, "Unknown task.").parse(req.params.id))).id;

export const codingRoutes = Router();
codingRoutes.use(requireAuth, requireRole("admin"));
codingRoutes.get("/tasks", async (req, res) => void res.json(await service.list(req.user!)));
codingRoutes.get("/repos", async (req, res) => void res.json(await writableRepos(req.user!, req.query.fresh === "1")));
codingRoutes.post("/tasks", async (req, res) => void res.status(201).json(await service.create(req.user!, service.taskBody.parse(req.body))));
codingRoutes.post("/shots", express.raw({ type: "image/*", limit: "4mb" }), async (req, res) =>
  void res.json(await service.uploadShot(req.user!, req.body, String(req.headers["content-type"] ?? "").split(";")[0]!.trim())));
codingRoutes.post("/plans", async (req, res) => void res.status(201).json(await startPlan(req.user!, planBody.parse(req.body))));
codingRoutes.get("/plans/:session", async (req, res) => void res.json(await planStatus(planSession.parse(req.params.session), planFile.parse(req.query.file))));
codingRoutes.post("/plans/:session/stop", async (req, res) => void res.json(await stopPlan(planSession.parse(req.params.session))));
codingRoutes.post("/voice", async (req, res) => void res.json(await draftFromVoice(voiceBody.parse(req.body), await writableRepos(req.user!).then(w => w.repos.map(r => r.fullName), () => []))));
codingRoutes.get("/tasks/:id", async (req, res) => void res.json(await service.get(await idOf(req))));
codingRoutes.post("/tasks/:id/changes", async (req, res) => void res.json(await service.askForChanges(req.user!, await idOf(req), service.changesBody.parse(req.body).text)));
codingRoutes.post("/tasks/:id/retry", async (req, res) => void res.json(await service.retry(await idOf(req))));
codingRoutes.post("/tasks/:id/budget", async (req, res) => void res.json(await service.raiseBudget(await idOf(req), service.budgetBody.parse(req.body).budgetCents)));
codingRoutes.get("/tasks/:id/database", async (req, res) => void res.json(await service.databaseChange(await idOf(req))));
// The preview: a link that needs no sign-in, for an hour (coding.drawn.ts).
codingRoutes.post("/tasks/:id/preview", async (req, res) => void res.json(await makePreviewLink(await service.loadTask(await idOf(req)))));
// One click into Vercel's test site of the task, signed in (coding.preview.ts). to: the page to open there.
codingRoutes.post("/tasks/:id/preview-link", async (req, res) =>
  void res.json(previewLink(req.user!, await service.loadTask(await idOf(req)), typeof req.body?.to === "string" ? req.body.to : undefined)));
codingRoutes.post("/tasks/:id/approve", async (req, res) => void res.json(await service.approve(req.user!, await idOf(req), service.approveBody.parse(req.body))));
codingRoutes.post("/tasks/:id/reject", async (req, res) => void res.json(await service.reject(await idOf(req))));

codingRoutes.use((err: unknown, _req: express.Request, _res: express.Response, next: express.NextFunction) => {
  if ((err as { type?: string })?.type === "entity.too.large") return next(new HttpError(413, "too_large", "The screenshot is too big (4 MB max)."));
  next(err);
});
