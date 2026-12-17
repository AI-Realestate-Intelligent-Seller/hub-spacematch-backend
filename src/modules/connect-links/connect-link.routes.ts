// /api/v1/connect-links: one-time links that start connecting an app (Google Drive, Google Calendar, Gmail).
//   POST /connect-links        (signed in) { app, listingId? } → { url, app, expiresInMinutes, singleUse }   never in a shared channel
//                              (listingId: required for "google-mail", a listing they can manage)
//   GET  /connect-links/:token (no sign-in: the token is the key) → the app's sign-in page, or /connected?result=expired
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/auth.js";
import { APPS, create, open } from "./connect-link.service.js";

export const connectLinkRoutes = Router();
connectLinkRoutes.use((_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  res.set("Referrer-Policy", "no-referrer");
  next();
});

connectLinkRoutes.get("/:token", async (req, res) => {
  await open(String(req.params.token), res);
});

connectLinkRoutes.post("/", requireAuth, async (req, res) => {
  const { app, listingId } = z.object({ app: z.enum(APPS), listingId: z.string().trim().min(1).max(120).optional() }).strict().parse(req.body ?? {});
  res.status(201).json(await create(req.user!, app, { channel: req.header("x-hub-channel") ?? undefined, slackTeam: req.header("x-hub-slack-team") ?? undefined }, listingId));
});
