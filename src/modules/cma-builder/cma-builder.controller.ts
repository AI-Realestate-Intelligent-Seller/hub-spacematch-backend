// HTTP only: validate input, call the service, send the result.
import type { Request, Response } from "express";
import type { AuthUser } from "../../types/auth.js";
import { HttpError, unauthorized } from "../../utils/http-error.js";
import { approvedFacts } from "./cma-builder.public.js";
import { fromUpload, readUpload } from "../assistant/assistant.uploads.js";
import * as service from "./cma-builder.service.js";
import type { ReportFormat } from "./report-export.js";
import * as v from "./cma-builder.validation.js";
import { approvalBody } from "../cma/cma.validation.js";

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
export async function approval(req: Request, res: Response) {
  res.json(await service.decideApproval(actor(req), reportId(req), approvalBody.parse(req.body).approve));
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
  if (req.query.view === "1") return viewPdf(req, res, format, download);
  sendReportFile(res, await service.pdf(actor(req), reportId(req), format, download), format, download);
}

/**
 * ?view=1: a link a person can open in a browser tab (Kohda's "Open the PDF" button). It goes to the file when it's
 * ready; while it's being made, a small page checks again every few seconds. The link itself never expires.
 */
async function viewPdf(req: Request, res: Response, format: ReportFormat, download: boolean) {
  let result: Awaited<ReturnType<typeof service.pdf>>;
  try {
    result = await service.pdf(actor(req), reportId(req), format, download);
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    const retry = error.status === 503;
    sendWaitPage(res, error.status, "The report isn't available yet", `${error.message}${retry ? " This page keeps trying." : ""}`, retry ? 15 : 0);
    return;
  }
  if (result.status === "ready") {
    res.setHeader("Cache-Control", "no-store");
    res.redirect(result.url);
    return;
  }
  if (result.status === "rendering") {
    sendWaitPage(res, 200, "Preparing your report…", "It opens here by itself, usually within a minute.", 4);
    return;
  }
  sendReportFile(res, result, format, download);
}

function sendWaitPage(res: Response, status: number, title: string, text: string, refreshSeconds: number) {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  res.setHeader("Cache-Control", "no-store");
  res.status(status);
  sendReportHtml(res, `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${
    refreshSeconds ? `<meta http-equiv="refresh" content="${refreshSeconds}">` : ""}<title>${esc(title)}</title></head>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#fffdf9;color:#30281e;font:16px/1.5 system-ui,sans-serif">
<main style="max-width:26rem;padding:2rem;text-align:center"><h1 style="font-size:1.35rem;margin:0 0 .5rem">${esc(title)}</h1><p style="margin:0;color:#6d6052">${esc(text)}</p></main></body></html>`);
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

// ---------- Sharing (view only) ----------
export async function shares(req: Request, res: Response) {
  res.json(await service.shares(actor(req), listingId(req)));
}
export async function share(req: Request, res: Response) {
  res.json(await service.share(actor(req), listingId(req), v.shareBody.parse(req.body).emails));
}
export async function unshare(req: Request, res: Response) {
  const p = v.shareParams.parse(req.params);
  res.json(await service.unshare(actor(req), p.id, p.email));
}
const sharedId = (req: Request) => v.sharedParams.parse(req.params).listingId;
export async function sharedWithMe(req: Request, res: Response) {
  res.json({ items: await service.sharedWithMe(actor(req)) });
}
export async function sharedView(req: Request, res: Response) {
  res.json(await service.sharedView(actor(req), sharedId(req)));
}
export async function sharedPreview(req: Request, res: Response) {
  const embedded = req.query.format === "json";
  const html = await service.sharedHtml(actor(req), sharedId(req), embedded);
  res.setHeader("Cache-Control", "no-store");
  if (embedded) {
    res.json({ html });
    return;
  }
  sendReportHtml(res, html);
}
export async function sharedPdf(req: Request, res: Response) {
  const format = req.query.format === "pptx" ? "pptx" : "pdf";
  const download = req.query.download === "1";
  sendReportFile(res, await service.sharedPdf(actor(req), sharedId(req), format, download), format, download);
}

// ---------- Seller's private report link ----------
export async function reportLink(req: Request, res: Response) {
  res.json(await service.reportLink(actor(req), listingId(req)));
}
export async function createReportLink(req: Request, res: Response) {
  res.json(await service.createReportLink(actor(req), listingId(req)));
}
const linkToken = (req: Request) => v.reportLinkParams.parse(req.params).token;
export async function publicReport(req: Request, res: Response) {
  res.json(await service.publicReport(linkToken(req)));
}
export async function publicReportHtml(req: Request, res: Response) {
  const html = await service.publicReportHtml(linkToken(req));
  res.setHeader("Cache-Control", "no-store");
  if (req.query.format === "json") {
    res.json({ html });
    return;
  }
  sendReportHtml(res, html);
}
export async function publicReportPdf(req: Request, res: Response) {
  const format = req.query.format === "pptx" ? "pptx" : "pdf";
  const download = req.query.download === "1";
  sendReportFile(res, await service.publicReportPdf(linkToken(req), format, download), format, download);
}
export async function reportOpened(req: Request, res: Response) {
  res.json(await service.reportOpened(linkToken(req)));
}
