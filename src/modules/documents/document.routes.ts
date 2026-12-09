// /api/v1/documents (signed in): PDFs made for the person (by Kohda, from text it wrote).
//   POST /documents/pdf  { title, markdown, fileName? } → { id, name, pages, url }   url = GET /documents/:id
//   GET  /documents/:id  → a short-lived download link (redirect); only the person who made it.
// Stored at documents/<userId>/<id>.pdf: the user id in the key is the ownership check.
import { Router } from "express";
import { z } from "zod";
import { config } from "../../config/index.js";
import { putObject, reportObjectExists, signedDownloadUrl } from "../../integrations/storage/storage.client.js";
import { requireAuth } from "../../middlewares/auth.js";
import { notFound, serviceUnavailable } from "../../utils/http-error.js";
import { randomString } from "../../utils/id.js";
import { markdownPdf } from "./document.pdf.js";

const pdfBody = z.object({
  title: z.string().trim().min(1).max(160),
  markdown: z.string().max(120_000),
  fileName: z.string().trim().max(120).optional(),
}).strict();
const idParam = z.string().regex(/^[\w-]{8,40}$/);
const keyOf = (userId: string, id: string) => `documents/${userId}/${id}.pdf`;
const safeName = (name: string) => `${name.replace(/[^\w .-]+/g, "").trim().replace(/\s+/g, "-").slice(0, 100) || "document"}.pdf`.replace(/\.pdf\.pdf$/i, ".pdf");

export const documentRoutes = Router();
documentRoutes.use(requireAuth);

documentRoutes.post("/pdf", async (req, res) => {
  if (!config.storage.isConfigured) throw serviceUnavailable("File storage is not configured.");
  const { title, markdown, fileName } = pdfBody.parse(req.body);
  const { bytes, pages } = await markdownPdf(title, markdown);
  const id = randomString(16);
  await putObject(keyOf(req.user!.id, id), Buffer.from(bytes), "application/pdf");
  const name = safeName(fileName ?? title);
  res.status(201).json({ id, name, pages, url: `/api/v1/documents/${id}?name=${encodeURIComponent(name)}` });
});

documentRoutes.get("/:id", async (req, res) => {
  const key = keyOf(req.user!.id, idParam.parse(req.params.id));
  if (!(await reportObjectExists(key))) throw notFound("That document isn't available.");
  const name = typeof req.query.name === "string" ? safeName(req.query.name.replace(/\.pdf$/i, "")) : "document.pdf";
  res.setHeader("Cache-Control", "no-store");
  res.redirect(await signedDownloadUrl(key, 300, name));
});
