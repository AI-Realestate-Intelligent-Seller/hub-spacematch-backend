// /api/v1/documents (signed in): files made for the person (by Kohda, from text it wrote).
//   POST /documents/pdf   { title, markdown, fileName? } → { id, name, pages, url }   url = GET /documents/:id
//   POST /documents/docx  { title, markdown, fileName? } → { id, name, url }          (Word)
//   POST /documents/xlsx  { title, sheets: [{ name, rows: [[cell…]…] }], fileName? } → { id, name, url }   (Excel)
//   POST /documents/deck  { kind, listingId? | seller?, address?, date?, agentEmail? } → { id, name, pages, url }   the listing presentation
//   GET  /documents/:id/preview?t=…  → see it in the browser first: a PDF in the browser's viewer; a Word or Excel file
//                             as a page made from its content (headings, lists, tables, sheets), with a Download button.
//   Each POST answers with url (download) and previewUrl.
//   GET  /documents/:id?t=…  → a short-lived download link (redirect). Anyone signed in to the Hub with the link (its
//                             signed token t, 7 days) can open it: the person Kohda answered (e.g. in Slack) may be
//                             signed in to the browser with another account. Without t: only the person who made it.
// Stored at documents/<userId>/<id>.<pdf|docx|xlsx>.
import { createHmac, timingSafeEqual } from "node:crypto";
import { type Request, Router } from "express";
import { z } from "zod";
import { config } from "../../config/index.js";
import { putObject, readReportObject, reportObjectExists, signedDownloadUrl, signedViewUrl } from "../../integrations/storage/storage.client.js";
import { requireAuth } from "../../middlewares/auth.js";
import { badRequest, forbidden, notFound, serviceUnavailable } from "../../utils/http-error.js";
import { randomString } from "../../utils/id.js";
import { can } from "../../shared/permissions.js";
import { deckContext } from "../listings/listing.service.js";
import { findActiveUserByEmail, findReportAgentProfile } from "../users/user.service.js";
import { markdownDocx, workbookXlsx } from "./document.office.js";
import { markdownPdf } from "./document.pdf.js";
import { type DeckInput, DECKS, deckName, listingDeck } from "./document.deck.js";
import { previewPage, type Source } from "./document.preview.js";

const pdfBody = z.object({
  title: z.string().trim().min(1).max(160),
  markdown: z.string().max(120_000),
  fileName: z.string().trim().max(120).optional(),
}).strict();
const cell = z.union([z.string().max(32_000), z.number(), z.boolean(), z.null()]);
const xlsxBody = z.object({
  title: z.string().trim().min(1).max(160),
  sheets: z.array(z.object({ name: z.string().max(100), rows: z.array(z.array(cell).max(200)).max(20_000) })).min(1).max(20)
    .refine(sheets => sheets.reduce((n, s) => n + s.rows.length, 0) <= 50_000, "At most 50,000 rows in all."),
  fileName: z.string().trim().max(120).optional(),
}).strict();
const deckBody = z.object({
  kind: z.enum(Object.keys(DECKS) as [keyof typeof DECKS]),
  listingId: z.string().min(1).max(64).optional(), // its seller, address and listing agent
  seller: z.string().trim().max(80).optional(), address: z.string().trim().max(120).optional(), date: z.iso.date().optional(),
  agentEmail: z.email().optional(), // staff: another agent's deck
}).strict();
const idParam = z.string().regex(/^[\w-]{8,40}$/);
const TYPES = { pdf: "application/pdf", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" } as const;
type Ext = keyof typeof TYPES;
const keyOf = (userId: string, id: string, ext: Ext = "pdf") => `documents/${userId}/${id}.${ext}`;
const safeName = (name: string, ext: Ext = "pdf") =>
  `${name.replace(/\.(pdf|docx|xlsx)$/i, "").replace(/[^\w .-]+/g, "").trim().replace(/\s+/g, "-").slice(0, 100) || "document"}.${ext}`;

const LINK_DAYS = 7;
function sign(payload: string) {
  if (!config.auth.secret) throw serviceUnavailable("Document links are unavailable (AUTH_SECRET is not set).");
  return createHmac("sha256", config.auth.secret).update("hub-document-link:v1:").update(payload).digest("base64url");
}

/** A token naming the file (owner, id, type) and when the link stops working, signed with the app's secret. */
export function linkToken(userId: string, id: string, ext: Ext, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ u: userId, i: id, e: ext, x: Math.floor(now / 1000) + LINK_DAYS * 86_400 })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

/** The file a token names, if the signature is right, it hasn't expired and it is for this id. */
export function readToken(token: string, id: string, now = Date.now()): { userId: string; ext: Ext } | null {
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const want = Buffer.from(sign(payload));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const t = JSON.parse(Buffer.from(payload, "base64url").toString()) as { u: string; i: string; e: string; x: number };
    if (t.i !== id || !(t.e in TYPES) || t.x * 1000 < now) return null;
    return { userId: t.u, ext: t.e as Ext };
  } catch {
    return null;
  }
}

const sourceKey = (userId: string, id: string) => `documents/${userId}/${id}.src.json`;

/** Stores the file (and, for Word and Excel, the content it was made from, for the preview) and answers with links. */
async function saved(userId: string, ext: Ext, bytes: Uint8Array, name: string, source?: Source) {
  const id = randomString(16);
  await putObject(keyOf(userId, id, ext), Buffer.from(bytes), TYPES[ext]);
  if (source) await putObject(sourceKey(userId, id), Buffer.from(JSON.stringify(source)), "application/json");
  const q = `name=${encodeURIComponent(name)}&t=${linkToken(userId, id, ext)}`;
  return { id, name, url: `/api/v1/documents/${id}?${q}`, previewUrl: `/api/v1/documents/${id}/preview?${q}` };
}

export const documentRoutes = Router();
documentRoutes.use(requireAuth);

documentRoutes.post("/pdf", async (req, res) => {
  if (!config.storage.isConfigured) throw serviceUnavailable("File storage is not configured.");
  const { title, markdown, fileName } = pdfBody.parse(req.body);
  const { bytes, pages } = await markdownPdf(title, markdown);
  res.status(201).json({ ...(await saved(req.user!.id, "pdf", bytes, safeName(fileName ?? title))), pages });
});

documentRoutes.post("/docx", async (req, res) => {
  if (!config.storage.isConfigured) throw serviceUnavailable("File storage is not configured.");
  const { title, markdown, fileName } = pdfBody.parse(req.body);
  res.status(201).json(await saved(req.user!.id, "docx", await markdownDocx(title, markdown), safeName(fileName ?? title, "docx"), { kind: "markdown", title, markdown }));
});

documentRoutes.post("/xlsx", async (req, res) => {
  if (!config.storage.isConfigured) throw serviceUnavailable("File storage is not configured.");
  const { title, sheets, fileName } = xlsxBody.parse(req.body);
  res.status(201).json(await saved(req.user!.id, "xlsx", await workbookXlsx(sheets), safeName(fileName ?? title, "xlsx"), { kind: "sheets", title, sheets }));
});

documentRoutes.post("/deck", async (req, res) => {
  if (!config.storage.isConfigured) throw serviceUnavailable("File storage is not configured.");
  const a = deckBody.parse(req.body);
  const me = req.user!;
  const listing = a.listingId ? await deckContext(me, a.listingId) : null;
  const email = (a.agentEmail ?? listing?.agent.email ?? me.email).toLowerCase();
  if (a.agentEmail && email !== me.email.toLowerCase() && email !== listing?.agent.email.toLowerCase() && !can(me, "listings.manage")) {
    throw forbidden("You can only make your own presentations.");
  }
  const [user, profile] = await Promise.all([findActiveUserByEmail(email), findReportAgentProfile(email)]);
  if (!user) throw badRequest("Pick an active agent.");
  const input: DeckInput = {
    kind: a.kind, date: a.date, seller: a.seller ?? listing?.sellerName ?? undefined, address: a.address ?? listing?.address,
    agent: { name: user.name, email: user.email, phone: user.phone ?? "", title: profile?.title ?? undefined },
  };
  const { bytes, pages } = await listingDeck(input);
  res.status(201).json({ ...(await saved(me.id, "pdf", bytes, safeName(deckName(input)))), pages });
});

/** Which stored file a request means: the signed link's, or (no link) the signed-in person's own. */
async function locate(req: Request) {
  const id = idParam.parse(req.params.id);
  const signed = typeof req.query.t === "string" ? readToken(req.query.t, id) : null;
  if (typeof req.query.t === "string" && !signed) throw notFound("That download link has expired or isn't valid. Ask Kohda to make the file again.");
  const owner = signed?.userId ?? req.user!.id;
  let ext: Ext | null = signed?.ext ?? null;
  if (!ext) {
    for (const candidate of Object.keys(TYPES) as Ext[]) {
      if (await reportObjectExists(keyOf(owner, id, candidate))) { ext = candidate; break; }
    }
  } else if (!(await reportObjectExists(keyOf(owner, id, ext)))) ext = null;
  if (!ext) throw notFound("That document isn't available.");
  const name = typeof req.query.name === "string" ? safeName(req.query.name, ext) : `document.${ext}`;
  return { id, owner, ext, key: keyOf(owner, id, ext), name };
}

documentRoutes.get("/:id/preview", async (req, res) => {
  const { id, owner, ext, key, name } = await locate(req);
  res.setHeader("Cache-Control", "no-store");
  if (ext === "pdf") return res.redirect(await signedViewUrl(key, 300, name, TYPES.pdf));
  const raw = await readReportObject(sourceKey(owner, id));
  const download = req.originalUrl.replace("/preview?", "?").replace(/\/preview$/, "");
  if (!raw) {
    // Made before previews existed: nothing to show but the download.
    return res.type("html").send(`<!doctype html><meta charset="utf-8"><p style="font:16px sans-serif;padding:24px">No preview for this file. <a href="${download.replace(/"/g, "&quot;")}">Download it</a>.</p>`);
  }
  res.set({ "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox allow-downloads allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation", "X-Content-Type-Options": "nosniff" });
  res.type("html").send(previewPage(JSON.parse(raw.toString()) as Source, { name, downloadUrl: download }));
});

documentRoutes.get("/:id", async (req, res) => {
  const { key, name } = await locate(req);
  res.setHeader("Cache-Control", "no-store");
  res.redirect(await signedDownloadUrl(key, 300, name));
});
