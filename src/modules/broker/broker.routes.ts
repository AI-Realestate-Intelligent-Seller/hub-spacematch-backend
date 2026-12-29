// /api/v1/broker (brokers; admins/ops pass ?brokerId= to open any broker's brokerage).
//   GET    /broker/overview                    → { broker, agents, pending }
//   GET    /broker/dashboard?agentId=&days=30  → stats, charts, leaderboard, activity, needs attention
//   GET    /broker/listings?agentId=&status=   → { rows }
//   GET    /broker/agents/:id                  → { agent, listings, leads }
//   POST   /broker/agents/:id/approve          → an agent's request to join is accepted
//   DELETE /broker/agents/:id                  → decline a request / take the agent out (listings stay theirs)
//   POST   /broker/invite { email, name?, note? } → invite link; they join under this broker
//   PATCH  /broker/brokerage { brokerageName?, brokeragePhone? }
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/auth.js";
import { can } from "../../shared/permissions.js";
import { forbidden } from "../../utils/http-error.js";
import * as service from "./broker.service.js";

const id = z.string().min(1).max(64);
const brokerId = z.object({ brokerId: id.optional() });
const text = (max: number) => z.string().trim().max(max);

export const brokerRoutes = Router();
brokerRoutes.use(requireAuth, (req, _res, next) => {
  if (req.user!.role !== "broker" && !can(req.user!, "brokers.view")) throw forbidden();
  next();
});

brokerRoutes.get("/overview", async (req, res) => {
  res.json(await service.overview(req.user!, brokerId.parse(req.query).brokerId));
});

brokerRoutes.get("/dashboard", async (req, res) => {
  const q = brokerId
    .extend({ includeLeads: z.literal("1").optional().transform(v => v === "1"), agentId: id.optional().or(z.literal("").transform(() => undefined)), days: z.coerce.number().int().refine(d => [7, 30, 90, 365].includes(d)).default(30) })
    .parse(req.query);
  res.json(await service.dashboard(req.user!, q));
});

brokerRoutes.get("/listings", async (req, res) => {
  const q = brokerId.extend({ agentId: id.optional().or(z.literal("").transform(() => undefined)), status: text(40).optional() }).parse(req.query);
  res.json(await service.teamListings(req.user!, q));
});

brokerRoutes.get("/agents/:id", async (req, res) => {
  res.json(await service.agentDetail(req.user!, id.parse(req.params.id), brokerId.parse(req.query).brokerId));
});

brokerRoutes.post("/agents/:id/approve", async (req, res) => {
  res.json(await service.approve(req.user!, id.parse(req.params.id), brokerId.parse(req.query).brokerId));
});

brokerRoutes.delete("/agents/:id", async (req, res) => {
  res.json(await service.removeAgent(req.user!, id.parse(req.params.id), brokerId.parse(req.query).brokerId));
});

brokerRoutes.post("/invite", async (req, res) => {
  const body = z
    .object({ email: z.email().transform(v => v.trim().toLowerCase()), name: text(120).optional(), note: text(500).optional(), brokerId: id.optional() })
    .strict()
    .parse(req.body);
  res.status(201).json(await service.inviteAgent(req.user!, body));
});

brokerRoutes.patch("/brokerage", async (req, res) => {
  const body = z
    .object({ brokerageName: text(160).nullable().optional(), brokeragePhone: text(40).nullable().optional(), brokerId: id.optional() })
    .strict()
    .parse(req.body);
  res.json(await service.updateBrokerage(req.user!, body));
});
