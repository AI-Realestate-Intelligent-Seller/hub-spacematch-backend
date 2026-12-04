import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/auth.js";
import { cardStyleSchema, catalog, GRAPHIC_TEMPLATES, templateHtml } from "./reel-catalog.js";
import * as service from "./reel.service.js";

export const reelStudioRoutes = Router();
// The effects catalog is fixed public data (template markup, names, preview paths): no session lookup, so it never
// waits for a database connection, and the browser keeps it for 10 minutes.
const catalogJson = JSON.stringify(catalog());
reelStudioRoutes.get("/catalog", (_req, res) => {
  res.set("Cache-Control", "public, max-age=600").type("application/json").send(catalogJson);
});
// A card's real markup for the order form's preview (same function the renderer uses). No session: it only formats text.
const json = (s: string | undefined): unknown => { try { return s ? JSON.parse(s) : undefined; } catch { return null; } };
const graphicQuery = z.object({
  template: z.string().max(40), animation: z.enum(["in-up", "in-left", "in-right", "pop"]),
  fields: z.string().max(2000).transform(json).pipe(z.record(z.string().max(20), z.string().max(120))),
  style: z.string().max(400).optional().transform(json).pipe(cardStyleSchema.optional()),
});
reelStudioRoutes.get("/catalog/graphic", (req, res) => {
  const q = graphicQuery.safeParse(req.query);
  if (!q.success || !GRAPHIC_TEMPLATES.some(t => t.id === q.data.template)) {
    res.status(400).json({ error: "Unknown card or bad fields." });
    return;
  }
  res.set("Cache-Control", "public, max-age=300").json({ html: templateHtml(q.data.template, q.data.fields, q.data.animation, q.data.style) });
});
reelStudioRoutes.use(requireAuth);

reelStudioRoutes.get("/broll", async (req, res) => {
  res.set("Cache-Control", "private, no-store").json(await service.brollFor(req.user!, service.asQuery.parse(req.query).as));
});
reelStudioRoutes.get("/broll/:cid", async (req, res) => {
  res.set("Cache-Control", "private, no-store").json(await service.brollPreviewFor(req.user!, req.params.cid, service.asQuery.parse(req.query).as));
});
const id = z.string().regex(/^[\w-]+$/).max(128);
reelStudioRoutes.get("/config", async (req, res) => { res.json(await service.configuration(req.user!)); });
reelStudioRoutes.get("/free", async (req, res) => { res.json(await service.freeInfo(req.user!, service.asQuery.parse(req.query).as)); });
reelStudioRoutes.get("/music", (_req, res) => { res.json(service.musicTracks()); });
reelStudioRoutes.get("/music/:track", (req, res) => {
  const file = service.musicFile(id.parse(req.params.track));
  if (!file) {
    res.status(404).json({ error: "Track not found." });
    return;
  }
  res.set("Cache-Control", "private, max-age=3600").sendFile(file);
});
const assetKinds = { video: ["video"], image: ["image"], audio: ["audio"], media: ["image", "video"] } as const;
reelStudioRoutes.get("/assets", async (req, res) => {
  const kind = z.enum(["video", "image", "audio", "media"]).catch("video").parse(req.query.kind);
  res.json(await service.assetList(req.user!, service.asQuery.parse(req.query).as, [...assetKinds[kind]]));
});
reelStudioRoutes.get("/drive", async (req, res) => { res.json(await service.driveList(req.user!, service.asQuery.parse(req.query).as)); });
reelStudioRoutes.post("/assets", async (req, res) => { res.status(201).json(await service.beginUpload(req.user!, service.uploadBody.parse(req.body))); });
reelStudioRoutes.post("/assets/:id/complete", async (req, res) => { res.json(await service.finishUpload(req.user!, id.parse(req.params.id), service.asQuery.parse(req.body).as)); });
reelStudioRoutes.get("/my-voice", async (req, res) => { res.json(await service.myVoice(req.user!, service.asQuery.parse(req.query).as)); });
reelStudioRoutes.post("/my-voice", async (req, res) => { res.status(202).json(await service.startVoiceClone(req.user!, service.myVoiceBody.parse(req.body))); });
reelStudioRoutes.delete("/my-voice", async (req, res) => { res.json(await service.removeVoice(req.user!, service.asQuery.parse(req.query).as)); });
reelStudioRoutes.get("/orders", async (req, res) => { res.json(await service.mine(req.user!, service.asQuery.parse(req.query).as)); });
reelStudioRoutes.get("/queue", async (req, res) => { res.json(await service.queue(req.user!)); });
reelStudioRoutes.get("/ledger", async (req, res) => { res.json(await service.ledger(req.user!)); });
reelStudioRoutes.post("/orders", async (req, res) => { res.status(201).json(await service.place(req.user!, service.placeBody.parse(req.body))); });
reelStudioRoutes.post("/orders/:id/actions", async (req, res) => { res.json(await service.transition(req.user!, id.parse(req.params.id), service.actionBody.parse(req.body))); });
