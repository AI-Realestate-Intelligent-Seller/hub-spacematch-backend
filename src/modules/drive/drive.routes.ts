// /api/v1/drive (signed in): Agent Videos on Google Drive.
// Connect flow: GET /drive/connect?kind=owner|agent&back=/path (or a one-time connect link, connect-links module) →
// Google → GET /drive/callback → back to the page with ?drive=connected|cancelled|failed. The pending sign-in lives in
// a short-lived signed cookie (integrations/google/google-flow.ts), so the callback works without a Hub sign-in.
import { Router } from "express";
import { z } from "zod";
import { DriveError, driveConfigured } from "../../integrations/google/drive.client.js";
import { startGoogle, takePending } from "../../integrations/google/google-flow.js";
import { requireAuth } from "../../middlewares/auth.js";
import { forbidden, serviceUnavailable } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import { finishLink } from "../connect-links/connect-link.service.js";
import { findActiveUser } from "../users/user.service.js";
import * as service from "./drive.service.js";
import { config } from "../../config/index.js";

const BACKS = ["/my-videos", "/settings", "/profile", "/profile?app=google-drive", "/settings?app=google-drive", "/", "/home", "/reels"];

const asQuery = z.object({ as: z.string().trim().toLowerCase().email().optional() });
const uploadBody = z.object({ name: z.string().trim().min(1).max(250), size: z.number().int().positive(), mimeType: z.string().trim().max(100), note: z.string().max(500).optional(), as: z.string().email().optional() }).strict();
const importBody = z.object({ fileIds: z.array(z.string().regex(/^[\w-]{10,200}$/)).min(1).max(20) }).strict();
const kindBody = z.object({ kind: z.enum(["owner", "agent"]) }).strict();

export const driveRoutes = Router();

/** GET /drive/callback (Google sends the browser back here; no Hub sign-in needed, see google-flow.ts). */
driveRoutes.get("/callback", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.set("Referrer-Policy", "no-referrer"); // the code is in this URL
  const pending = takePending(req.headers.cookie, res, "drive");
  if (!pending || pending.state !== req.query.state) return void res.redirect(`${config.appUrl}/connected?app=google-drive&result=expired`);
  const done = async (result: string, extra = "") => pending.link
    ? finishLink(pending.link, result)
    : `${config.appUrl}${pending.back}${pending.back.includes("?") ? "&" : "?"}drive=${result}${extra}`;
  if (req.query.error === "access_denied") return void res.redirect(await done("cancelled"));
  const user = await findActiveUser(pending.userId);
  if (typeof req.query.code !== "string" || !user) return void res.redirect(await done("failed"));
  try {
    await service.saveConnection({ id: user.id, email: user.email, name: user.name, role: user.role }, pending.kind, req.query.code, pending.verifier);
    res.redirect(await done("connected"));
  } catch (e) {
    logger.warn("drive: connect failed", { kind: pending.kind, error: String(e) });
    res.redirect(await done("failed", e instanceof DriveError && e.reason ? `&reason=${encodeURIComponent(e.reason)}` : ""));
  }
});

driveRoutes.use(requireAuth);
driveRoutes.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

driveRoutes.get("/me", async (req, res) => {
  res.json(await service.personalStatus(req.user!));
});

driveRoutes.get("/status", async (req, res) => {
  res.json(await service.status(req.user!, asQuery.parse(req.query).as));
});

driveRoutes.get("/videos", async (req, res) => {
  res.json(await service.videos(req.user!, asQuery.parse(req.query).as));
});

driveRoutes.post("/upload", async (req, res) => {
  res.json(await service.uploadSession(req.user!, uploadBody.parse(req.body ?? {})));
});

// A video attached in the Kohda chat → the agent's My videos folder (the worker copies it).
const fromUploadBody = z.object({ upload: z.string().regex(/^up:[\w-]{10,40}$/), note: z.string().max(500).optional(), as: z.string().email().optional() }).strict();
driveRoutes.post("/from-upload", async (req, res) => {
  res.status(202).json(await service.importFromChat(req.user!, fromUploadBody.parse(req.body ?? {})));
});

driveRoutes.get("/picker", async (req, res) => {
  res.json(await service.pickerConfig(req.user!));
});

driveRoutes.post("/import", async (req, res) => {
  res.status(202).json(await service.importPicked(req.user!, importBody.parse(req.body ?? {}).fileIds));
});

driveRoutes.post("/disconnect", async (req, res) => {
  res.json(await service.disconnect(req.user!, kindBody.parse(req.body ?? {}).kind));
});

/** GET /drive/connect?kind=owner|agent&back=/my-videos → Google's consent screen. */
driveRoutes.get("/connect", async (req, res) => {
  if (!driveConfigured()) throw serviceUnavailable("Google Drive isn't set up yet (Google sign-in settings).");
  const kind = z.enum(["owner", "agent"]).parse(req.query.kind ?? "agent");
  if (kind === "owner" && req.user!.role !== "admin") throw forbidden("Only an admin can connect the SpaceMatch Drive.");
  // back: a known page, or (from the Kohda chat) any plain Hub page path, so the chat picks up where it was.
  const wanted = typeof req.query.back === "string" ? req.query.back : "";
  const back = BACKS.includes(wanted) || /^\/[\w/-]{0,200}$/.test(wanted) && !wanted.startsWith("//") ? wanted : kind === "owner" ? "/settings" : "/my-videos";
  startGoogle(res, "drive", { userId: req.user!.id, kind, back, loginHint: kind === "agent" ? req.user!.email : undefined });
});
