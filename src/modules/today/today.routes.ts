// /api/v1/today (signed in): the Home page's Lofty "Today" card.
//   GET  /today?agentName=…           → { agentName, data, updatedAt, refreshing, error }
//   POST /today/refresh { agentName? } → { started }   (rebuilds now unless refreshed in the last 10 min)
// agentName is only honoured for admin/ops ("view as" on Home); agents always get their own day.
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/auth.js";
import * as service from "./today.service.js";

const agentName = z.string().trim().min(1).max(120).optional();

export const todayRoutes = Router();
todayRoutes.use(requireAuth);

todayRoutes.get("/", async (req, res) => {
  res.json(await service.mine(req.user!, agentName.parse(req.query.agentName || undefined)));
});

todayRoutes.post("/refresh", async (req, res) => {
  const body = z.object({ agentName }).parse(req.body ?? {});
  res.json(await service.requestRefresh(req.user!, body.agentName));
});
