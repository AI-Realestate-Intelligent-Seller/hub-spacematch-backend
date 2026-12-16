// /api/v1/drive (signed in): Agent Videos on Google Drive.
// Connect flow: GET /drive/connect?kind=owner|agent&back=/path → Google → GET /drive/callback → back to the page
// with ?drive=connected|cancelled|failed. The pending sign-in lives in a short-lived signed cookie (PKCE verifier).
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { config } from "../../config/index.js";
import { authUrl, DriveError, driveConfigured } from "../../integrations/google/drive.client.js";
import { requireAuth } from "../../middlewares/auth.js";
import { badRequest, forbidden, serviceUnavailable } from "../../utils/http-error.js";
import { logger } from "../../utils/logger.js";
import * as service from "./drive.service.js";

const CALLBACK = "/api/v1/drive/callback";
const COOKIE = "hub_drive_state";
const TTL = 10 * 60 * 1000;
const BACKS = ["/my-videos", "/settings", "/profile", "/profile?app=google-drive", "/settings?app=google-drive", "/", "/home", "/reels"];
const pendingSchema = z.object({ userId: z.string(), kind: z.enum(["owner", "agent"]), back: z.string(), state: z.string(), verifier: z.string(), expires: z.number() });
const cookieOptions = () => ({ httpOnly: true, sameSite: "lax" as const, path: CALLBACK, secure: new URL(config.appUrl).protocol === "https:" });
const sign = (v: string) => createHmac("sha256", config.auth.secret ?? "").update("drive:v1:").update(v).digest("base64url");

function readPending(header: string | undefined) {
  const raw = header?.split(";").map(s => s.trim()).find(s => s.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? "";
  const [payload, signature] = raw.split(".");
  if (!payload || !signature) return null;
  const a = Buffer.from(sign(payload));
  const b = Buffer.from(signature);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const v = pendingSchema.safeParse(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
  return v.success && v.data.expires >= Date.now() ? v.data : null;
}

const asQuery = z.object({ as: z.string().trim().toLowerCase().email().optional() });
const uploadBody = z.object({ name: z.string().trim().min(1).max(250), size: z.number().int().positive(), mimeType: z.string().trim().max(100), note: z.string().max(500).optional(), as: z.string().email().optional() }).strict();
const importBody = z.object({ fileIds: z.array(z.string().regex(/^[\w-]{10,200}$/)).min(1).max(20) }).strict();
const kindBody = z.object({ kind: z.enum(["owner", "agent"]) }).strict();

export const driveRoutes = Router();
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
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ userId: req.user!.id, kind, back, state, verifier, expires: Date.now() + TTL })).toString("base64url");
  res.cookie(COOKIE, `${payload}.${sign(payload)}`, { ...cookieOptions(), maxAge: TTL });
  res.redirect(authUrl({ state, codeChallenge: createHash("sha256").update(verifier).digest("base64url"), loginHint: kind === "agent" ? req.user!.email : undefined }));
});

/** GET /drive/callback (Google sends the browser back here). */
driveRoutes.get("/callback", async (req, res) => {
  const pending = readPending(req.headers.cookie);
  if (!pending || pending.userId !== req.user!.id || pending.state !== req.query.state) throw badRequest("The Google connection expired. Go back and try again.");
  res.clearCookie(COOKIE, cookieOptions());
  const back = (result: string, extra = "") => `${config.appUrl}${pending.back}${pending.back.includes("?") ? "&" : "?"}drive=${result}${extra}`;
  if (req.query.error === "access_denied") return void res.redirect(back("cancelled"));
  if (typeof req.query.code !== "string") return void res.redirect(back("failed"));
  try {
    await service.saveConnection(req.user!, pending.kind, req.query.code, pending.verifier);
    res.redirect(back("connected"));
  } catch (e) {
    logger.warn("drive: connect failed", { kind: pending.kind, error: String(e) });
    res.redirect(back("failed", e instanceof DriveError && e.reason ? `&reason=${encodeURIComponent(e.reason)}` : ""));
  }
});
