import express, { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/auth.js";
import { fromUpload, readUpload } from "../assistant/assistant.uploads.js";
import * as adoption from "./adoption.service.js";
import * as roster from "./roster.service.js";

const email = z.email().max(254);
const input = z.object({
  email, name: z.string().max(200), phone: z.string().max(60), title: z.string().max(200).optional(), lic: z.string().max(100).optional(),
  mredId: z.string().trim().max(40).regex(/^[A-Za-z0-9 -]*$/, "An MRED agent ID has only letters and digits.").optional(),
  bio: z.string().max(4000).optional(), isNew: z.boolean(),
});

// /api/v1/team (signed in): Team roster + Agent logins (admins + ops), adoption scoreboard (admins), page pings (everyone).
export const teamRoutes = Router();
teamRoutes.use(requireAuth);
teamRoutes.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });

teamRoutes.get("/roster", async (req, res) => { res.json(await roster.roster(req.user!)); });
teamRoutes.post("/roster", async (req, res) => { res.json(await roster.saveAgent(req.user!, input.parse(req.body))); });
teamRoutes.put("/roster/:email/photo", express.raw({ type: "image/jpeg", limit: "3mb" }), async (req, res) => {
  // A JPEG body (Team page), or { upload: "up:…" }: a photo attached in the Kohda chat.
  const body = Buffer.isBuffer(req.body) ? req.body
    : (await readUpload(req.user!, fromUpload.parse(req.body).upload, { maxBytes: 3 * 1024 ** 2, types: /^image\/jpeg$/, what: "photo (JPEG)" })).body;
  res.json(await roster.setPhoto(req.user!, email.parse(req.params.email), body));
});
teamRoutes.post("/roster/:email/remove", async (req, res) => { res.json(await roster.removeAgent(req.user!, email.parse(req.params.email))); });
teamRoutes.post("/roster/:email/restore", async (req, res) => { res.json(await roster.restoreAgent(req.user!, email.parse(req.params.email))); });
teamRoutes.post("/roster/:email/folder", async (req, res) => { res.json(await roster.retryFolder(req.user!, email.parse(req.params.email))); });

teamRoutes.get("/logins", async (req, res) => { res.json({ rows: await roster.logins(req.user!) }); });
teamRoutes.post("/logins/:email/reset", async (req, res) => { res.json(await roster.resetLogin(req.user!, email.parse(req.params.email))); });

teamRoutes.get("/adoption", async (req, res) => {
  const { week } = z.object({ week: z.coerce.number().int().positive().optional() }).parse(req.query);
  res.json(await adoption.scoreboard(req.user!, week));
});
teamRoutes.post("/activity", async (req, res) => {
  await adoption.ping(req.user!, z.object({ area: z.string().max(60) }).parse(req.body).area);
  res.json({ ok: true });
});
