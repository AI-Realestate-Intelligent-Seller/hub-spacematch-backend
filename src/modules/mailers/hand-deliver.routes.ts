// /api/v1/listings/:id/hand-deliver (the listing team): free cards for the nearest homes
//   GET / · POST / { design, count, condos } · GET /:setId/print · POST /:setId/printed · DELETE /:setId
import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/auth.js";
import * as service from "./hand-deliver.service.js";

const body = z.object({
  design: z.enum(service.HAND_DESIGNS, { error: "Pick a card." }),
  count: z.literal(service.HAND_COUNTS, { error: "Pick 50, 100 or 200 homes." }),
  condos: z.boolean(),
}).strict();

export const handDeliverRoutes = Router();
const r = Router({ mergeParams: true });
handDeliverRoutes.use("/:id/hand-deliver", requireAuth, r);
type P = { id: string; setId: string };
r.get<P>("/", async (req, res) => void res.json(await service.list(req.user!, req.params.id)));
r.post<P>("/", async (req, res) => void res.status(201).json(await service.create(req.user!, req.params.id, body.parse(req.body))));
r.get<P>("/:setId/print", async (req, res) => {
  res.set("Cache-Control", "private, no-store").json(await service.printData(req.user!, req.params.id, req.params.setId));
});
r.post<P>("/:setId/printed", async (req, res) => void res.json(await service.markPrinted(req.user!, req.params.id, req.params.setId)));
r.delete<P>("/:setId", async (req, res) => void res.json(await service.remove(req.user!, req.params.id, req.params.setId)));
