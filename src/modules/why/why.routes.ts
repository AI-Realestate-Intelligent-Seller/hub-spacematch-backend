import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/auth.js";
import * as s from "./why.service.js";

const as = z.object({ as: z.email().optional() });
const token = z.string().min(1).max(40);

// /api/v1/why (signed in): the agent's tool screen and Home tile.
export const whyRoutes = Router();
whyRoutes.use(requireAuth);
whyRoutes.get("/", async (req, res) => {
  res.set("Cache-Control", "no-store").json(await s.overview(req.user!, as.parse(req.query).as));
});
whyRoutes.post("/tutorial", async (req, res) => {
  const { answers } = z.object({ answers: z.array(z.number().int()).max(20) }).parse(req.body);
  res.json(await s.completeTutorial(req.user!, answers));
});
whyRoutes.post("/links", async (req, res) => {
  const input = z.object({
    as: z.email().optional(), prospectName: z.string().max(200), path: z.enum(s.PATHS), channel: z.enum(s.CHANNELS).catch("copy"),
  }).parse(req.body);
  res.json(await s.createLink(req.user!, input));
});
whyRoutes.patch("/links/:token", async (req, res) => {
  const { channel } = z.object({ channel: z.enum(s.CHANNELS) }).parse(req.body);
  await s.setChannel(req.user!, token.parse(req.params.token), channel);
  res.json({ ok: true });
});
whyRoutes.get("/team", async (req, res) => {
  res.set("Cache-Control", "no-store").json({ rows: await s.teamAdoption(req.user!) });
});

// /api/v1/public/why (no login): the prospect's page /m/<slug>?k=<token>.
export const publicWhyRoutes = Router();
publicWhyRoutes.get("/:slug", async (req, res) => {
  const k = z.string().max(40).optional().parse(req.query.k);
  res.set("Cache-Control", "no-store").json(await s.publicPage(z.string().max(120).parse(req.params.slug), k));
});
publicWhyRoutes.post("/ping", async (req, res) => {
  await s.ping(z.object({
    token, open: z.boolean().optional(), section: z.string().max(80).optional(), action: z.string().max(120).optional(),
    path: z.enum(s.PATHS).optional(),
  }).parse(req.body));
  res.json({ ok: true });
});
publicWhyRoutes.post("/request", async (req, res) => {
  await s.request(s.requestInput.parse(req.body));
  res.json({ ok: true });
});
