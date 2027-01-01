// /api/v1/mred (signed in): MRED MLS (connectMLS) through MLS Grid, read-only.
//   GET    /status                                            { connected, message, myAgentId, salesLoaded }
//   GET    /sales?period=career|12m|range&from&to&side&agentEmail  closed sales count (staff: any agent by email)
//   GET    /listings/:mlsNumber                               one listing's details, live from MRED
//   GET    /admin                                             admins: the connection (Settings › MRED MLS)
//   POST   /connect { token }                                 admins: checked with MLS Grid, then saved sealed
//   POST   /test                                              admins: is the token in use still accepted?
//   DELETE /connect                                           admins: remove the token, MRED off
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/auth.js";
import * as service from "./mred.service.js";

const day = z.preprocess(v => v || undefined, z.iso.date().optional());
const salesQuery = z.object({
  period: z.enum(["career", "12m", "range"]).default("career"),
  from: day, to: day,
  side: z.enum(["list", "buy", "both"]).default("both"),
  agentEmail: z.preprocess(v => v || undefined, z.email().optional()),
});

export const mredRoutes = Router();
mredRoutes.use(requireAuth, (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});

mredRoutes.get("/status", async (req, res) => { res.json(await service.status(req.user!)); });
mredRoutes.get("/sales", async (req, res) => {
  const q = salesQuery.parse(req.query);
  res.json(await service.sales(req.user!, { ...q, period: q.period === "career" && (q.from || q.to) ? "range" : q.period }));
});
mredRoutes.get("/listings/:mlsNumber", async (req, res) => {
  res.json(await service.listing(req.user!, z.string().trim().min(1).max(40).parse(req.params.mlsNumber)));
});

mredRoutes.get("/admin", async (req, res) => { res.json(await service.adminInfo(req.user!)); });
mredRoutes.post("/connect", async (req, res) => {
  res.json(await service.connect(req.user!, z.object({ token: z.string().trim().min(1).max(600) }).parse(req.body).token));
});
mredRoutes.post("/test", async (req, res) => { res.json(await service.test(req.user!)); });
mredRoutes.delete("/connect", async (req, res) => { res.json(await service.disconnect(req.user!)); });
