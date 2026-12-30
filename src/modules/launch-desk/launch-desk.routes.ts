// /api/v1/listings/:id/launch/* (listing team; the office only for sheet, mls and tan)
//   GET media · POST uploads · POST media · PUT media/:mediaId/cover · DELETE media/:mediaId · PUT link
//   PUT facts · PUT copy · POST approve-copy · POST draft · POST read-mls · GET sheet · PUT mls · PUT tan
// /api/v1/launch-desk (listings.manage): every open listing and what the office still has to do
// /api/v1/launch-desk/status[?listing=id] (signed in): each launch as a timeline (own listings; the office sees all)
// /api/v1/public/listing-photos/:mediaId (no sign-in): a listing's cover photo
import { Router } from "express";
import { z } from "zod";
import { requireAuth, requirePermission } from "../../middlewares/auth.js";
import * as service from "./launch-desk.service.js";

const words = (max: number) => z.string().trim().max(max).optional();
const uploadBody = z.object({ contentType: z.string().max(60), size: z.number().int().positive() }).strict();
const mediaBody = z.object({ key: z.string().max(200), name: z.string().trim().max(200).transform(n => n.slice(0, 160) || "file") }).strict();
const linkBody = z.object({ url: z.union([z.literal("").transform(() => null), z.null(), z.url({ protocol: /^https?$/, error: "The link must start with https://" }).max(600)]) }).strict();
const factsBody = z.object({ facts: z.record(z.string().max(40), z.string().max(2000)) }).strict();
const copyBody = z.object({ remarks: words(4000), tan: words(2000), caption: words(2200) }).strict();
const mlsBody = z.object({
  mlsNumber: z.string().trim().max(20).nullable().transform(v => v?.replace(/\D/g, "") || null)
    .refine(v => v === null || (v.length >= 6 && v.length <= 10), "Enter the MLS # (8 digits for MRED)."),
  mlsStatus: z.enum(["Private", "Active"]).nullable().default(null),
}).strict().refine(v => !v.mlsNumber || v.mlsStatus, { message: "Pick Private or Active.", path: ["mlsStatus"] });
const readBody = z.object({
  text: z.string().trim().max(200_000).default("").transform(t => t.slice(0, 40_000)),
  files: z.array(z.object({
    name: z.string().max(200).default("listing"), type: z.enum(["application/pdf", "image/jpeg", "image/png", "image/webp"]), data: z.base64(),
  })).max(4, "Add up to 4 files.").default([]).refine(f => f.reduce((n, x) => n + x.data.length, 0) < 5_000_000, "Those files are too big. Keep them under 3.5 MB in total."),
}).strict();

export const listingLaunchRoutes = Router();
const r = Router({ mergeParams: true });
listingLaunchRoutes.use("/:id/launch", requireAuth, r);
type P = { id: string; mediaId: string };

r.get<P>("/media", async (req, res) => void res.json(await service.media(req.user!, req.params.id)));
r.post<P>("/uploads", async (req, res) => {
  const b = uploadBody.parse(req.body);
  res.status(201).json(await service.startUpload(req.user!, req.params.id, b.contentType, b.size));
});
r.post<P>("/media", async (req, res) => void res.status(201).json(await service.addMedia(req.user!, req.params.id, mediaBody.parse(req.body))));
r.put<P>("/media/:mediaId/cover", async (req, res) => void res.json(await service.setCover(req.user!, req.params.id, req.params.mediaId)));
r.delete<P>("/media/:mediaId", async (req, res) => void res.json(await service.removeMedia(req.user!, req.params.id, req.params.mediaId)));
r.put<P>("/link", async (req, res) => void res.json(await service.setMediaLink(req.user!, req.params.id, linkBody.parse(req.body).url)));
r.put<P>("/facts", async (req, res) => void res.json(await service.saveFacts(req.user!, req.params.id, factsBody.parse(req.body).facts)));
r.put<P>("/copy", async (req, res) => void res.json(await service.saveCopy(req.user!, req.params.id, copyBody.parse(req.body))));
r.post<P>("/approve-copy", async (req, res) => void res.json(await service.approveCopy(req.user!, req.params.id)));
r.post<P>("/draft", async (req, res) => void res.json(await service.draftCopy(req.user!, req.params.id)));
r.post<P>("/read-mls", async (req, res) => {
  const b = readBody.parse(req.body);
  res.json(await service.readMls(req.user!, req.params.id, b.text, b.files));
});
r.get<P>("/sheet", async (req, res) => void res.json(await service.sheet(req.user!, req.params.id)));
r.put<P>("/mls", async (req, res) => void res.json(await service.setMls(req.user!, req.params.id, mlsBody.parse(req.body))));
r.put<P>("/tan", async (req, res) => void res.json(await service.setTan(req.user!, req.params.id, z.object({ done: z.boolean() }).parse(req.body).done)));

export const launchDeskRoutes = Router();
launchDeskRoutes.get("/", requireAuth, requirePermission("listings.manage"), async (_req, res) => void res.json(await service.desk()));

launchDeskRoutes.get("/status", requireAuth, async (req, res) => {
  res.json(await service.status(req.user!, z.string().max(40).optional().parse(req.query.listing || undefined)));
});

export const publicListingPhotoRoutes = Router();
publicListingPhotoRoutes.get("/:mediaId", async (req, res) => {
  const url = await service.publicCover(req.params.mediaId);
  res.set("Cache-Control", "public, max-age=1800").redirect(302, url);
});
