// /api/v1/card-payments: "Pay by card" (Stripe Checkout).
//   GET    /info                 what the pages need: is it on, the fee, and (confirmers) the connection
//   POST   /connect              confirmers: { apiKey, feeMode } (checked with Stripe, then saved sealed)
//   PATCH  /fee                  confirmers: { feeMode: "agent" | "absorb" }
//   DELETE /connect              confirmers: turn Pay by card off
//   POST   /start                { kind: list|lob|reel|ad, id } → { url } of Stripe's payment page
//   GET    /return?s=<session>   /pay/return: asks Stripe now, returns the payment's state
//   GET    /payments             staff: all card payments (admin panel)
//   POST   /webhook              Stripe (signed, raw body; mounted in app.ts before express.json)
import express, { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/auth.js";
import { CARD_KINDS } from "./card-payment.model.js";
import * as service from "./card-payment.service.js";

const feeMode = z.enum(["agent", "absorb"]);

/** Stripe calls this one: the signature is checked against the exact bytes, so the body stays raw. */
export const cardWebhookRoute = Router();
cardWebhookRoute.post("/", express.raw({ type: "*/*", limit: "1mb" }), async (req, res) => {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from("");
  res.json(await service.webhook(raw, req.header("stripe-signature")));
});

export const cardPaymentRoutes = Router();
cardPaymentRoutes.use(requireAuth, (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});

cardPaymentRoutes.get("/info", async (req, res) => { res.json(await service.info(req.user!)); });
cardPaymentRoutes.get("/payments", async (req, res) => { res.json(await service.list(req.user!)); });
cardPaymentRoutes.post("/connect", async (req, res) => {
  const b = z.object({ apiKey: z.string().trim().min(12).max(300), feeMode }).parse(req.body);
  res.json(await service.connect(req.user!, b.apiKey, b.feeMode));
});
cardPaymentRoutes.patch("/fee", async (req, res) => {
  res.json(await service.setFee(req.user!, z.object({ feeMode }).parse(req.body).feeMode));
});
cardPaymentRoutes.delete("/connect", async (req, res) => { res.json(await service.disconnect(req.user!)); });
cardPaymentRoutes.post("/start", async (req, res) => {
  const b = z.object({ kind: z.enum(CARD_KINDS), id: z.string().min(1).max(64) }).parse(req.body);
  res.json(await service.start(req.user!, b.kind, b.id));
});
cardPaymentRoutes.get("/return", async (req, res) => {
  const s = z.string().regex(/^cs_[A-Za-z0-9_]{6,200}$/, "Unknown payment.").parse(req.query.s);
  res.json({ payment: await service.returned(req.user!, s) });
});
