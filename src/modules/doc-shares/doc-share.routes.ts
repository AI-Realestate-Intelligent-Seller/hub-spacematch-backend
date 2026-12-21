// /api/v1/doc-shares (signed in) and /api/v1/public/docs/:token (the client's link, no sign-in).
//   POST /doc-shares/uploads { count }  → { items: [{ key, uploadUrl }] }  (the browser PUTs each PDF)
//   POST /doc-shares { agent?, clientName, channel, docs: [{ kind, fileName, key }] } → { token, path }
//   GET  /doc-shares/mine?agentEmail=   → the latest 8 sends with opens
//   GET  /public/docs/:token            → agent + PDF links;  POST /public/docs/:token/open → count a visit
import { type Request, Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/auth.js";
import { unauthorized } from "../../utils/http-error.js";
import * as service from "./doc-share.service.js";

const actor = (req: Request) => {
  if (!req.user) throw unauthorized();
  return req.user;
};

const uploadsBody = z.object({ count: z.number().int().min(1).max(service.MAX_DOCS) }).strict();
const createBody = z.object({
  agent: z.object({ name: z.string().trim().min(1).max(120), email: z.string().trim().email(), phone: z.string().trim().max(40).nullish() }).optional(),
  clientName: z.string().max(60).default(""),
  channel: z.enum(["text", "email", "copy"]).default("copy"),
  docs: z.array(z.object({ kind: z.string().max(20), fileName: z.string().max(160), key: z.string().min(1).max(300) })).min(1, "Pick at least one document.").max(service.MAX_DOCS),
}).strict();
const tokenParams = z.object({ token: z.string().trim().regex(/^[A-Za-z0-9]{8,32}$/) });

export const docShareRoutes = Router();
docShareRoutes.use(requireAuth);
docShareRoutes.post("/uploads", async (req, res) => {
  res.json(await service.uploads(actor(req), uploadsBody.parse(req.body).count));
});
docShareRoutes.post("/", async (req, res) => {
  res.status(201).json(await service.create(actor(req), createBody.parse(req.body)));
});
docShareRoutes.get("/mine", async (req, res) => {
  res.json(await service.mine(actor(req), typeof req.query.agentEmail === "string" ? req.query.agentEmail : undefined));
});

export const publicDocShareRoutes = Router();
publicDocShareRoutes.get("/:token", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json(await service.publicView(tokenParams.parse(req.params).token));
});
publicDocShareRoutes.post("/:token/open", async (req, res) => {
  res.json(await service.opened(tokenParams.parse(req.params).token));
});
