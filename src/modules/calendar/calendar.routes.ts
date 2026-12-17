// /api/v1/calendar: the person's own Google Calendar.
//   GET    /calendar/me                → { configured, connection | null }   (never the tokens)
//   GET    /calendar/connect?back=     → Google's consent screen (or a one-time connect link, connect-links module)
//   GET    /calendar/callback          Google sends the browser back here (no Hub sign-in needed: google-flow.ts)
//   PATCH  /calendar/me { syncHub }    copy Hub appointments + open houses into it, or stop
//   POST   /calendar/sync              copy now
//   DELETE /calendar/me?removeCopies=1 disconnect (optionally removing the future events the Hub copied in)
//   GET    /calendar/events?from=&to=  their events (ISO times; default the next 7 days, at most 62 days)
//   POST   /calendar/events            { title, start, end, location?, notes? } add an event
import { Router } from "express";
import { z } from "zod";
import { config } from "../../config/index.js";
import { startGoogle, takePending } from "../../integrations/google/google-flow.js";
import { DriveError } from "../../integrations/google/drive.client.js";
import { requireAuth } from "../../middlewares/auth.js";
import { logger } from "../../utils/logger.js";
import { finishLink } from "../connect-links/connect-link.service.js";
import { findActiveUser } from "../users/user.service.js";
import * as service from "./calendar.service.js";

export const calendarRoutes = Router();
calendarRoutes.use((_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});

calendarRoutes.get("/callback", async (req, res) => {
  res.set("Referrer-Policy", "no-referrer"); // the code is in this URL
  const pending = takePending(req.headers.cookie, res, "calendar");
  if (!pending || pending.state !== req.query.state) return void res.redirect(`${config.appUrl}/connected?app=google-calendar&result=expired`);
  const done = async (result: string) => pending.link
    ? finishLink(pending.link, result)
    : `${config.appUrl}${pending.back}${pending.back.includes("?") ? "&" : "?"}calendar=${result}`;
  if (req.query.error === "access_denied") return void res.redirect(await done("cancelled"));
  const user = await findActiveUser(pending.userId);
  if (typeof req.query.code !== "string" || !user) return void res.redirect(await done("failed"));
  try {
    await service.saveConnection({ id: user.id, email: user.email, name: user.name, role: user.role }, req.query.code, pending.verifier);
    res.redirect(await done("connected"));
  } catch (e) {
    logger.warn("calendar: connect failed", { error: String(e) });
    res.redirect(await done(e instanceof DriveError && e.reason === "scope" ? "no-access" : "failed"));
  }
});

calendarRoutes.use(requireAuth);

calendarRoutes.get("/me", async (req, res) => void res.json(await service.mine(req.user!)));

calendarRoutes.get("/connect", (req, res) => {
  service.configuredOrThrow();
  const wanted = typeof req.query.back === "string" ? req.query.back : "";
  const back = /^\/[\w/?=&-]{0,200}$/.test(wanted) && !wanted.startsWith("//") ? wanted : "/settings?app=google-calendar";
  startGoogle(res, "calendar", { userId: req.user!.id, kind: "agent", back, loginHint: req.user!.email }, service.calendarGrant());
});

calendarRoutes.patch("/me", async (req, res) =>
  void res.json(await service.setSyncHub(req.user!, z.object({ syncHub: z.boolean() }).strict().parse(req.body ?? {}).syncHub)));

calendarRoutes.post("/sync", async (req, res) => void res.json(await service.syncNow(req.user!)));

calendarRoutes.delete("/me", async (req, res) =>
  void res.json(await service.disconnect(req.user!, ["1", "true"].includes(String(req.query.removeCopies ?? "")))));

const isoTime = z.string().trim().max(40).refine(v => !Number.isNaN(Date.parse(v)), "Use an ISO date-time, e.g. 2026-12-18T14:00:00-06:00.");
calendarRoutes.get("/events", async (req, res) => {
  const q = z.object({ from: isoTime.optional(), to: isoTime.optional() }).parse(req.query);
  res.json(await service.events(req.user!, q.from ? new Date(q.from) : undefined, q.to ? new Date(q.to) : undefined));
});

calendarRoutes.post("/events", async (req, res) => {
  const body = z.object({
    title: z.string().trim().min(1).max(200),
    start: isoTime,
    end: isoTime,
    location: z.string().trim().max(300).optional(),
    notes: z.string().trim().max(2000).optional(),
  }).strict().parse(req.body ?? {});
  res.status(201).json(await service.addEvent(req.user!, body));
});
