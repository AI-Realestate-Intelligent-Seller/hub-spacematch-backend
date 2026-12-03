import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/auth.js";
import { catalog } from "./reel-catalog.js";
import * as service from "./reel.service.js";

export const reelStudioRoutes = Router();
// The effects catalog is fixed public data (template markup, names, preview paths): no session lookup, so it never
// waits for a database connection, and the browser keeps it for 10 minutes.
const catalogJson = JSON.stringify(catalog());
reelStudioRoutes.get("/catalog", (_req, res) => {
  res.set("Cache-Control", "public, max-age=600").type("application/json").send(catalogJson);
});
reelStudioRoutes.use(requireAuth);
const id = z.string().regex(/^[\w-]+$/).max(128);
reelStudioRoutes.get("/config", async (req, res) => { res.json(await service.configuration(req.user!)); });
reelStudioRoutes.get("/free", async (req, res) => { res.json(await service.freeInfo(req.user!, service.asQuery.parse(req.query).as)); });
reelStudioRoutes.get("/assets", async (req, res) => { res.json(await service.assetList(req.user!, service.asQuery.parse(req.query).as)); });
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
