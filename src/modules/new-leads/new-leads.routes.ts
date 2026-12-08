// /api/v1/new-leads (signed in; admins + ops, checked in the service).
//   GET  /new-leads/board                       → { me, sync, rows }
//   GET  /new-leads/home-count                  → { today, urgent, todo } | null
//   GET  /new-leads/needs-now                   → { items, more } | null  (Home "Needs you now": red leads, staff)
//   POST /new-leads/sync                        → { ran, error? }   (Refresh: skipped if synced < 1 min ago)
//   POST /new-leads/:id/call    { result, note? }
//   POST /new-leads/:id/handled { handled: "done" | "not_lead" | "" }
//   POST /new-leads/:id/desk                    → { id }  (Lead Desk row)
//   POST /new-leads/:id/text, /:id/cma          → 501 until Quo / CMA hand-off are built
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/auth.js";
import * as service from "./new-leads.service.js";

const id = z.string().min(1).max(64);

export const newLeadsRoutes = Router();
newLeadsRoutes.use(requireAuth);
newLeadsRoutes.use((_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});

newLeadsRoutes.get("/board", async (req, res) => {
  res.json(await service.board(req.user!));
});
newLeadsRoutes.get("/home-count", async (req, res) => {
  res.json(await service.homeCount(req.user!));
});
newLeadsRoutes.get("/needs-now", async (req, res) => {
  res.json(await service.needsNow(req.user!));
});
newLeadsRoutes.post("/sync", async (req, res) => {
  res.json(await service.syncNow(req.user!));
});
newLeadsRoutes.post("/:id/call", async (req, res) => {
  const b = z.object({ result: z.string().max(60), note: z.string().max(1000).optional() }).parse(req.body);
  res.json(await service.logCall(req.user!, id.parse(req.params.id), b.result, b.note));
});
newLeadsRoutes.post("/:id/handled", async (req, res) => {
  const b = z.object({ handled: z.enum(["done", "not_lead", ""]) }).parse(req.body);
  res.json(await service.setHandled(req.user!, id.parse(req.params.id), b.handled));
});
newLeadsRoutes.post("/:id/desk", async (req, res) => {
  res.json(await service.toDesk(req.user!, id.parse(req.params.id)));
});
newLeadsRoutes.post("/:id/text", () => service.notYet("text"));
newLeadsRoutes.post("/:id/cma", async (req, res) => {
  res.json(await service.orderCma(req.user!, id.parse(req.params.id)));
});
