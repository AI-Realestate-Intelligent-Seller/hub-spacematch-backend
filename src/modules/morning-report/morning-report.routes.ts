// /api/v1/morning-reports (admin + ops): the daily Morning report.
//   GET  /morning-reports?limit=30  → { rows: { date, counts, createdAt }[] }  newest first
//   GET  /morning-reports/latest    → { report | null }
//   GET  /morning-reports/:date     → { report }  (YYYY-MM-DD, 404 if none)
//   POST /morning-reports/rebuild   → { date }    admin only; rebuilds today's report, no Slack DMs
import { Router } from "express";
import { z } from "zod";
import { requireAuth, requirePermission, requireRole } from "../../middlewares/auth.js";
import { notFound } from "../../utils/http-error.js";
import * as service from "./morning-report.service.js";

export const morningReportRoutes = Router();
morningReportRoutes.use(requireAuth, requirePermission("morning_report.view"));

morningReportRoutes.get("/", async (req, res) => {
  const limit = z.coerce.number().int().min(1).max(90).default(30).parse(req.query.limit ?? undefined);
  res.json(await service.list(limit));
});

morningReportRoutes.get("/latest", async (_req, res) => {
  res.json(await service.latest());
});

morningReportRoutes.post("/rebuild", requireRole("admin"), async (_req, res) => {
  const row = await service.generate();
  res.json({ date: row.reportDate });
});

morningReportRoutes.get("/:date", async (req, res) => {
  const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).parse(req.params.date);
  const report = await service.byDate(date, req.user!.email);
  if (!report) throw notFound("No morning report for that day.");
  res.json({ report });
});
