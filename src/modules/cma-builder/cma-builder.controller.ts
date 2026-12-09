// HTTP only: validate input, call the service, send the result.
import type { Request, Response } from "express";
import type { AuthUser } from "../../types/auth.js";
import { unauthorized } from "../../utils/http-error.js";
import { approvedFacts } from "./cma-builder.public.js";
import { fromUpload, readUpload } from "../assistant/assistant.uploads.js";
import * as service from "./cma-builder.service.js";
import type { ReportFormat } from "./report-export.js";
import * as v from "./cma-builder.validation.js";

function actor(req: Request): AuthUser {
  if (!req.user) throw unauthorized();
  return req.user;
}
const listingId = (req: Request) => v.listingParams.parse(req.params).id;
const reportId = (req: Request) => v.reportParams.parse(req.params).id;

/** Report HTML is shown in a sandboxed iframe: no scripts, no outside requests. */
function sendReportHtml(res: Response, html: string) {
  res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-ancestors 'self'");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.type("html").send(html);
}

// ---------- /listings/:id/cma ----------
export const providers = (_req: Request, res: Response) => res.json(service.providers());
export async function defaults(req: Request, res: Response) {
  res.json(await service.defaults(actor(req), listingId(req)));
}
export async function request(req: Request, res: Response) {
  res.status(202).json(await service.request(actor(req), listingId(req), v.requestBody.parse(req.body)));
}
export async function status(req: Request, res: Response) {
  res.json(await service.status(actor(req), listingId(req)));
}
export async function current(req: Request, res: Response) {
  res.json(await service.current(actor(req), listingId(req)));
}
export async function history(req: Request, res: Response) {
  const q = v.historyQuery.parse(req.query);
  res.json(await service.history(actor(req), listingId(req), q.limit, q.offset));
}
export async function context(req: Request, res: Response) {
  res.json(await service.context(actor(req), listingId(req)));
}
export async function facts(req: Request, res: Response) {
  const id = listingId(req);
  await service.status(actor(req), id); // access check
  res.json(await approvedFacts(id));
}

// ---------- /cma-reports/:id ----------
export async function listRequests(req: Request, res: Response) {
  res.json(await service.listRequests(actor(req)));
}
export async function get(req: Request, res: Response) {
  res.json(await service.get(actor(req), reportId(req)));
}
export async function update(req: Request, res: Response) {
  res.json(await service.update(actor(req), reportId(req), v.patchReportBody.parse(req.body)));
}
export async function comparables(req: Request, res: Response) {
  res.json(await service.comparables(actor(req), reportId(req)));
}
export async function comparableEnrichmentStatus(req: Request, res: Response) {
  res.setHeader("Cache-Control", "no-store");
  res.json(await service.comparableEnrichmentStatus(actor(req), reportId(req)));
}
export async function enrichComparables(req: Request, res: Response) {
  const result = await service.enrichComparables(actor(req), reportId(req), v.enrichComparablesBody.parse(req.body ?? {}).after);
  if (!res.headersSent) res.status(202).json(result);
}
export async function addComparable(req: Request, res: Response) {
  res.status(201).json(await service.addComparable(actor(req), reportId(req), v.addCompBody.parse(req.body)));
}
export async function updateComparable(req: Request, res: Response) {
  const p = v.compParams.parse(req.params);
  res.json(await service.updateComparable(actor(req), p.id, p.comparableId, v.patchCompBody.parse(req.body)));
}
export async function removeComparable(req: Request, res: Response) {
  const p = v.compParams.parse(req.params);
  res.json(await service.removeComparable(actor(req), p.id, p.comparableId));
}
export async function selection(req: Request, res: Response) {
  res.json(await service.setSelection(actor(req), reportId(req), v.selectionBody.parse(req.body).selectedIds));
}
export async function importCsv(req: Request, res: Response) {
  // { csv } (pasted or picked in the app), or { upload: "up:…" }: a CSV attached in the Kohda chat.
  const csv = req.body && typeof req.body === "object" && "upload" in req.body
    ? (await readUpload(actor(req), fromUpload.parse(req.body).upload, { maxBytes: 900_000, types: /^(text\/|application\/(csv|vnd\.ms-excel|octet-stream))/, what: "CSV file" })).body.toString("utf8")
    : v.importBody.parse(req.body).csv;
  res.json(await service.importCsv(actor(req), reportId(req), csv));
}
export async function calculate(req: Request, res: Response) {
  res.json(await service.calculate(actor(req), reportId(req)));
}
export async function publish(req: Request, res: Response) {
  v.publishBody.parse(req.body);
  res.json(await service.publish(actor(req), reportId(req)));
}
export async function revise(req: Request, res: Response) {
  res.json(await service.revise(actor(req), reportId(req)));
}
export async function refresh(req: Request, res: Response) {
  const { provider, refreshPortals } = v.refreshBody.parse(req.body ?? {});
  res.status(202).json(await service.refresh(actor(req), reportId(req), { provider, refreshPortals }));
}
export async function retry(req: Request, res: Response) {
  res.status(202).json(await service.retry(actor(req), reportId(req)));
}
export async function cancel(req: Request, res: Response) {
  res.json(await service.cancel(actor(req), reportId(req)));
}
export async function preview(req: Request, res: Response) {
  const embedded = req.query.format === "json";
  const html = await service.previewHtml(actor(req), reportId(req), req.query.audience === "seller" ? "seller" : "agent", embedded);
  res.setHeader("Cache-Control", "no-store");
  if (embedded) {
    res.json({ html });
    return;
  }
  sendReportHtml(res, html);
}
export async function pdf(req: Request, res: Response) {
  const format = req.query.format === "pptx" ? "pptx" : "pdf";
  const download = req.query.download === "1";
  sendReportFile(res, await service.pdf(actor(req), reportId(req), format, download), format, download);
}

function sendReportFile(res: Response, result: Awaited<ReturnType<typeof service.pdf>>, format: ReportFormat, download: boolean) {
  res.setHeader("Cache-Control", "no-store");
  if (result.status !== "file") {
    res.json(result);
    return;
  }
  res.setHeader("Content-Disposition", `${download ? "attachment" : "inline"}; filename="CMA-v${result.version}.${format}"`);
  res.type(format === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.presentationml.presentation").send(result.file);
}

// ---------- /portal/:token/cma (seller, public) ----------
const token = (req: Request) => v.tokenParams.parse(req.params).token;
export async function sellerCma(req: Request, res: Response) {
  res.setHeader("Cache-Control", "no-store");
  res.json(await service.sellerCma(token(req)));
}
export async function sellerReport(req: Request, res: Response) {
  sendReportHtml(res, await service.sellerReportHtml(token(req)));
}
export async function sellerPdf(req: Request, res: Response) {
  const format = req.query.format === "pptx" ? "pptx" : "pdf";
  const download = req.query.download === "1";
  sendReportFile(res, await service.sellerPdf(token(req), format, download), format, download);
}
